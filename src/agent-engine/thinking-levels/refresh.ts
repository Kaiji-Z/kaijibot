/**
 * `kaijibot thinking-levels refresh`: re-verify each model's thinking ladder
 * with small probes and atomically write the user-level evidence table.
 *
 * Probe semantics (docs/auto-thinking-levels.md §5, frozen):
 * - "accepted" = the endpoint returned HTTP 200 for a probe pinned to that
 *   level;
 * - "proven" = HTTP 200 AND reasoning tokens (or reasoning_content) observed
 *   in the response, proving the level had an effect;
 * - a 400/422 that names the thinking parameter records a rejection with TTL,
 *   so the auto router stops trying it until re-verification;
 * - anything else (authentication, billing, a rate limit, a wrong URL, a
 *   timeout) is an "error": it says nothing about the level and must never
 *   hide it.
 *
 * Credentials: a probe sends the key `resolveApiKey` returns for its model. A
 * model without one is reported as "skipped-no-key" and sends nothing — a
 * probe never goes out with a made-up key.
 *
 * Probe budget: at most three attempts per model×level inside 24h (goal
 * budget line). A probe that is skipped does not consume budget.
 */

import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { piAiStreamFn } from "../transport.js";
import { isThinkingLevelRejectionMessage } from "./downgrade.js";
import { ThinkingEvidenceStore } from "./evidence.js";
import { PI_LEVEL_ORDER, type PiThinkingLevel } from "./tiers.js";

export type RefreshProbeStatus =
  | "accepted"
  | "proven"
  | "rejected"
  | "skipped-budget"
  | "skipped-no-key"
  | "error";

export interface RefreshProbeResult {
  provider: string;
  modelId: string;
  level: PiThinkingLevel;
  status: RefreshProbeStatus;
  httpStatus?: number;
  detail?: string;
}

export interface RefreshReport {
  probedAt: string;
  evidencePath: string;
  results: RefreshProbeResult[];
  summary: {
    accepted: number;
    proven: number;
    rejected: number;
    skipped: number;
    noKey: number;
    error: number;
  };
}

export interface RefreshOptions {
  /** Restrict to one provider id. */
  provider?: string;
  /** Restrict to models whose id contains one of these fragments. */
  modelFilter?: string[];
  /** Max levels probed per model (ladder order, cheapest first). Default: all. */
  maxLevelsPerModel?: number;
  evidence?: ThinkingEvidenceStore;
  /**
   * The API key a probe sends for a model. No key, no probe: every level of a
   * model is then reported as "skipped-no-key".
   */
  resolveApiKey?: (model: Model<Api>) => string | undefined;
  /** Probe prompt; tiny by default to keep the cost negligible. */
  probeText?: string;
  /** Per-probe timeout ms. */
  timeoutMs?: number;
  models: Model<Api>[];
}

const PROBE_TEXT = "ping";
const DEFAULT_TIMEOUT_MS = 30_000;
const DETAIL_MAX_CHARS = 200;

export async function refreshThinkingLevels(options: RefreshOptions): Promise<RefreshReport> {
  const evidence = options.evidence ?? new ThinkingEvidenceStore();
  const results: RefreshProbeResult[] = [];
  const probeText = options.probeText ?? PROBE_TEXT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  for (const model of options.models) {
    if (options.provider && model.provider !== options.provider) {
      continue;
    }
    if (options.modelFilter?.length && !options.modelFilter.some((f) => model.id.includes(f))) {
      continue;
    }
    const apiKey = options.resolveApiKey?.(model)?.trim() || undefined;
    // Probe pi levels the model declares (string entries + pass-through
    // non-off keys of the map); null-mapped levels are skipped as unsupported.
    const levels = probeLevelsForModel(model).slice(
      0,
      options.maxLevelsPerModel ?? PI_LEVEL_ORDER.length,
    );
    for (const level of levels) {
      if (!apiKey) {
        results.push({
          provider: model.provider,
          modelId: model.id,
          level,
          status: "skipped-no-key",
        });
        continue;
      }
      if (evidence.probeBudgetRemaining(model.provider, model.id, level) <= 0) {
        results.push({
          provider: model.provider,
          modelId: model.id,
          level,
          status: "skipped-budget",
        });
        continue;
      }
      await evidence.recordProbeAttempt(model.provider, model.id, level);
      const outcome = await probeLevel(model, level, apiKey, probeText, timeoutMs);
      if (outcome.status === "accepted" || outcome.status === "proven") {
        await evidence.recordAcceptance(model.provider, model.id, level, outcome.status);
      } else if (outcome.status === "rejected") {
        await evidence.recordRejection(model.provider, model.id, level, {
          httpStatus: outcome.httpStatus,
        });
      }
      results.push({
        provider: model.provider,
        modelId: model.id,
        level,
        ...outcome,
      });
    }
  }

  const summary = {
    accepted: results.filter((r) => r.status === "accepted").length,
    proven: results.filter((r) => r.status === "proven").length,
    rejected: results.filter((r) => r.status === "rejected").length,
    skipped: results.filter((r) => r.status === "skipped-budget").length,
    noKey: results.filter((r) => r.status === "skipped-no-key").length,
    error: results.filter((r) => r.status === "error").length,
  };
  return {
    probedAt: new Date().toISOString(),
    evidencePath: evidence.path,
    results,
    summary,
  };
}

/** The pi levels worth probing: non-null map entries + absent keys, excluding off. */
function probeLevelsForModel(model: Model<Api>): PiThinkingLevel[] {
  const map = model.thinkingLevelMap as Record<string, string | null | undefined> | undefined;
  const levels: PiThinkingLevel[] = [];
  for (const level of PI_LEVEL_ORDER) {
    if (level === "off") {
      continue;
    }
    const mapped = map?.[level];
    if (mapped === null) {
      continue;
    }
    levels.push(level as PiThinkingLevel);
  }
  return levels;
}

interface ProbeOutcome {
  status: "accepted" | "proven" | "rejected" | "error";
  httpStatus?: number;
  detail?: string;
}

/** Parameter names and refusal wordings of a thinking-level rejection. */
const PARAMETER_WORDS = /reasoning|thinking|effort/i;
const REFUSAL_WORDS = /not supported|unsupported|invalid|illegal|must be one of|非法|不支持|无效/i;

/**
 * Classify a failed probe. Only a 400/422 whose message names the thinking
 * parameter is a level rejection; every other failure (401/403 auth, 402
 * billing, 404 wrong URL, 429 rate limit, 5xx, transport errors, timeouts)
 * is an "error" — recording it as a rejection would hide a perfectly good
 * level for the whole TTL.
 */
export function classifyProbeFailure(rawMessage: string | undefined): ProbeOutcome {
  const detail = (rawMessage ?? "").trim().slice(0, DETAIL_MAX_CHARS);
  if (!detail) {
    return { status: "error", detail: "probe attempt failed" };
  }
  // Client-side HTTP failures surface as "<status>: <body>".
  const statusMatch = detail.match(/^(\d{3})\s*:/);
  const httpStatus = statusMatch ? Number.parseInt(statusMatch[1] ?? "", 10) : undefined;
  const namesTheParameter =
    isThinkingLevelRejectionMessage(detail) ||
    /not supported|unsupported/i.test(detail) ||
    (PARAMETER_WORDS.test(detail) && REFUSAL_WORDS.test(detail));
  const isParameterRefusalStatus = httpStatus === 400 || httpStatus === 422;
  if ((httpStatus === undefined || isParameterRefusalStatus) && namesTheParameter) {
    return { status: "rejected", httpStatus, detail };
  }
  return { status: "error", httpStatus, detail };
}

async function probeLevel(
  model: Model<Api>,
  level: PiThinkingLevel,
  apiKey: string,
  probeText: string,
  timeoutMs: number,
): Promise<ProbeOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const stream = await piAiStreamFn(
      model,
      {
        messages: [
          { role: "user", content: [{ type: "text", text: probeText }], timestamp: Date.now() },
        ] as never,
      },
      {
        apiKey,
        reasoning: level,
        maxTokens: 256,
        signal: controller.signal,
      },
    );
    let finalMessage:
      | {
          stopReason?: string;
          errorMessage?: string;
          usage?: { reasoning?: number };
        }
      | undefined;
    for await (const event of stream) {
      // pi-ai's terminal events: "done" carries the final message; "error"
      // carries the failed attempt under `error` (same message shape).
      if (event.type === "done") {
        finalMessage = (event as { message?: typeof finalMessage }).message ?? finalMessage;
      } else if (event.type === "error") {
        const failed = (event as { error?: typeof finalMessage }).error;
        if (failed) {
          finalMessage = failed;
          if (!failed.stopReason) {
            failed.stopReason = "error";
          }
        }
      }
    }
    const message = finalMessage;
    if (!message) {
      return { status: "error", detail: "no terminal message" };
    }
    if (message.stopReason === "error" || message.stopReason === "aborted") {
      return classifyProbeFailure(message.errorMessage);
    }
    const hasReasoningTokens = (message.usage?.reasoning ?? 0) > 0;
    return {
      status: hasReasoningTokens ? "proven" : "accepted",
      detail: hasReasoningTokens
        ? "reasoning tokens observed"
        : "no reasoning tokens in probe reply",
    };
  } catch (error) {
    return { status: "error", detail: String(error).slice(0, DETAIL_MAX_CHARS) };
  } finally {
    clearTimeout(timer);
  }
}

/** CLI/JSON shape for `kaijibot thinking-levels refresh --json`. */
export function reportToJson(report: RefreshReport): string {
  return JSON.stringify(report, null, 2);
}

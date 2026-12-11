/**
 * `kaijibot thinking-levels refresh`: re-verify each model's thinking ladder
 * with small probes and atomically write the user-level evidence table.
 *
 * Probe semantics (docs/auto-thinking-levels.md §5, frozen):
 * - "accepted" = the endpoint returned HTTP 200 for a probe pinned to that
 *   level;
 * - "proven" = HTTP 200 AND reasoning tokens (or reasoning_content) observed
 *   in the response, proving the level had an effect;
 * - a 400 that names the thinking parameter records a rejection with TTL, so
 *   the auto router stops trying it until re-verification.
 *
 * Probe budget: at most three attempts per model×level inside 24h (goal
 * budget line). Refresh never invents wire formats: models whose dialect is
 * unknown are reported as pass-through (conservative fallback) and skipped.
 */

import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { piAiStreamFn } from "../transport.js";
import { ThinkingEvidenceStore } from "./evidence.js";
import { PI_LEVEL_ORDER, type PiThinkingLevel } from "./tiers.js";

export interface RefreshProbeResult {
  provider: string;
  modelId: string;
  level: PiThinkingLevel;
  status: "accepted" | "proven" | "rejected" | "skipped-budget" | "error";
  httpStatus?: number;
  detail?: string;
}

export interface RefreshReport {
  probedAt: string;
  evidencePath: string;
  results: RefreshProbeResult[];
  summary: { accepted: number; proven: number; rejected: number; skipped: number; error: number };
}

export interface RefreshOptions {
  /** Restrict to one provider id. */
  provider?: string;
  /** Restrict to models whose id contains one of these fragments. */
  modelFilter?: string[];
  /** Max levels probed per model (ladder order, cheapest first). Default: all. */
  maxLevelsPerModel?: number;
  evidence?: ThinkingEvidenceStore;
  /** Probe prompt; tiny by default to keep the cost negligible. */
  probeText?: string;
  /** Per-probe timeout ms. */
  timeoutMs?: number;
  models: Model<Api>[];
}

const PROBE_TEXT = "ping";
const DEFAULT_TIMEOUT_MS = 30_000;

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
    // Probe pi levels the model declares (string entries + pass-through
    // non-off keys of the map); null-mapped levels are skipped as unsupported.
    const levels = probeLevelsForModel(model).slice(
      0,
      options.maxLevelsPerModel ?? PI_LEVEL_ORDER.length,
    );
    for (const level of levels) {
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
      const outcome = await probeLevel(model, level, probeText, timeoutMs);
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

async function probeLevel(
  model: Model<Api>,
  level: PiThinkingLevel,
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
        apiKey: "probe",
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
      const detail = message.errorMessage ?? "";
      // Client-side HTTP rejections surface as "4xx: <body>"; text matching
      // keeps provider-specific wordings working on top of that.
      return /(^|\D)4\d\d\s*:|not supported|unsupported|invalid|reasoning|thinking/i.test(detail)
        ? { status: "rejected", detail: detail.slice(0, 200) }
        : { status: "error", detail: detail.slice(0, 200) || "probe attempt failed" };
    }
    const hasReasoningTokens = (message.usage?.reasoning ?? 0) > 0;
    return {
      status: hasReasoningTokens ? "proven" : "accepted",
      detail: hasReasoningTokens
        ? "reasoning tokens observed"
        : "no reasoning tokens in probe reply",
    };
  } catch (error) {
    return { status: "error", detail: String(error).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

/** CLI/JSON shape for `kaijibot thinking-levels refresh --json`. */
export function reportToJson(report: RefreshReport): string {
  return JSON.stringify(report, null, 2);
}

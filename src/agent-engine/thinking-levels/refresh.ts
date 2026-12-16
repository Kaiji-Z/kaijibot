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
import { declaredEffortsToPiLevels, type ThinkingSourceDeclaration } from "./capability.js";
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
  /** Reasoning tokens the probe reply reported, when the provider breaks them out. */
  reasoningTokens?: number;
  /** Whether the level is in the host declaration's effort list (declaration-bearing models only). */
  declaredSupported?: boolean;
}

/** One model's default-effort probe: which supported level does "send nothing" behave like. */
export interface DefaultProbeReport {
  provider: string;
  modelId: string;
  /** Reasoning tokens of the request sent without an effort. */
  defaultReasoningTokens: number;
  perLevel: {
    level: PiThinkingLevel;
    reasoningTokens: number;
    /** True when the reply hit the probe's output cap — the count is a lower bound. */
    censored?: boolean;
  }[];
  /** True when the default request itself hit the output cap. */
  defaultCensored?: boolean;
  /** The supported level whose reasoning tokens sit closest to the default request. */
  closest?: { level: PiThinkingLevel; deltaRatio: number };
  /** Comparable per-level samples (200 replies with token counts). */
  n: number;
}

export type ErrorEnumProbeStatus = "enumerated" | "unenumerable" | "accepted-invalid" | "error";

/** One model's error-enum probe: what a deliberately invalid effort reveals. */
export interface ErrorEnumProbeReport {
  provider: string;
  modelId: string;
  status: ErrorEnumProbeStatus;
  /** Effort names the endpoint's error message declared legal. */
  values?: string[];
  detail?: string;
}

/** A host declaration attached to the report for one model. */
export interface RefreshReportDeclaration {
  provider: string;
  modelId: string;
  supportedEfforts?: readonly string[] | null;
  defaultEffort?: string;
  mandatory?: boolean;
}

export interface RefreshReport {
  probedAt: string;
  evidencePath: string;
  results: RefreshProbeResult[];
  declarations: RefreshReportDeclaration[];
  /** Present only when the caller opted into the default-effort probe. */
  defaultProbes?: DefaultProbeReport[];
  /** Present only when the caller opted into the error-enum probe. */
  errorEnumProbes?: ErrorEnumProbeReport[];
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
  /**
   * The per-host reasoning declaration for a model (e.g. OpenRouter's models
   * API). When given with a supported-effort list, probes outside the list
   * are skipped and every probe result carries `declaredSupported`, so the
   * output shows declared vs measured per level.
   */
  resolveDeclaration?: (model: Model<Api>) => ThinkingSourceDeclaration | undefined;
  /**
   * Opt-in default-effort probe: one request without an effort plus one per
   * supported level with a large output cap, compared by reasoning-token
   * counts. The conclusion is statistical ("closest to X"), never an
   * assertion — providers vary run to run. Each call draws on the same
   * per-level probe budget; a starved call is skipped.
   */
  probeDefaultEffort?: boolean;
  /** Output cap for the default-effort probe (reasoning shares it). Default 8192. */
  defaultProbeMaxTokens?: number;
  /**
   * Opt-in error-enum probe: one deliberately invalid effort value; a 400/422
   * that names the thinking parameter and lists legal values is parsed out.
   */
  probeErrorEnum?: boolean;
  /** Probe prompt; tiny by default to keep the cost negligible. */
  probeText?: string;
  /** Per-probe timeout ms. */
  timeoutMs?: number;
  models: Model<Api>[];
}

const PROBE_TEXT = "ping";
const DEFAULT_TIMEOUT_MS = 30_000;
const DETAIL_MAX_CHARS = 200;
const DEFAULT_PROBE_MAX_TOKENS = 8192;
const DEFAULT_PROBE_LEVEL = "off";
const ENUM_PROBE_LEVEL = "enum";
const ENUM_PROBE_VALUE = "__kaijibot_invalid_effort__";

/**
 * The stream fn for a bare request: strips every effort/thinking field the
 * adapter wrote, so the wire carries none and the provider default applies.
 */
function bareRequestStreamFn(): typeof piAiStreamFn {
  return (model, context, options) =>
    piAiStreamFn(model, context, {
      ...options,
      onPayload: (payload, modelArg) => {
        if (payload && typeof payload === "object") {
          const p = payload as Record<string, unknown>;
          delete p.reasoning;
          delete p.reasoningEffort;
          delete p.reasoning_effort;
          delete p.thinking;
          delete p.enable_thinking;
        }
        return options?.onPayload?.(payload, modelArg);
      },
    });
}

/** The enum probe sends its invalid value through the map, past pi-ai's clamp. */
function enumProbeModel(model: Model<Api>): Model<Api> {
  return {
    ...model,
    thinkingLevelMap: {
      ...(model.thinkingLevelMap as Record<string, string | null | undefined> | undefined),
      minimal: ENUM_PROBE_VALUE,
    },
  } as Model<Api>;
}

export async function refreshThinkingLevels(options: RefreshOptions): Promise<RefreshReport> {
  const evidence = options.evidence ?? new ThinkingEvidenceStore();
  const results: RefreshProbeResult[] = [];
  const declarations: RefreshReportDeclaration[] = [];
  const defaultProbes: DefaultProbeReport[] = [];
  const errorEnumProbes: ErrorEnumProbeReport[] = [];
  const probeText = options.probeText ?? PROBE_TEXT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  for (const model of options.models) {
    if (options.provider && model.provider !== options.provider) {
      continue;
    }
    if (options.modelFilter?.length && !options.modelFilter.some((f) => model.id.includes(f))) {
      continue;
    }
    const declaration = options.resolveDeclaration?.(model);
    const declaredPiLevels =
      declaration && Array.isArray(declaration.supportedEfforts)
        ? new Set(declaredEffortsToPiLevels(declaration.supportedEfforts))
        : undefined;
    if (declaration) {
      declarations.push({
        provider: model.provider,
        modelId: model.id,
        ...(declaration.supportedEfforts !== undefined
          ? { supportedEfforts: declaration.supportedEfforts }
          : {}),
        ...(declaration.defaultEffort !== undefined
          ? { defaultEffort: declaration.defaultEffort }
          : {}),
        ...(declaration.mandatory !== undefined ? { mandatory: declaration.mandatory } : {}),
      });
    }
    const apiKey = options.resolveApiKey?.(model)?.trim() || undefined;
    // Probe pi levels the model declares (string entries + pass-through
    // non-off keys of the map); null-mapped levels are skipped as unsupported.
    const levels = probeLevelsForModel(model)
      .filter((level) => declaredPiLevels === undefined || declaredPiLevels.has(level))
      .slice(0, options.maxLevelsPerModel ?? PI_LEVEL_ORDER.length);
    for (const level of levels) {
      if (!apiKey) {
        results.push({
          provider: model.provider,
          modelId: model.id,
          level,
          status: "skipped-no-key",
          ...(declaredPiLevels ? { declaredSupported: declaredPiLevels.has(level) } : {}),
        });
        continue;
      }
      if (evidence.probeBudgetRemaining(model.provider, model.id, level) <= 0) {
        results.push({
          provider: model.provider,
          modelId: model.id,
          level,
          status: "skipped-budget",
          ...(declaredPiLevels ? { declaredSupported: declaredPiLevels.has(level) } : {}),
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
        status: outcome.status,
        ...(outcome.httpStatus !== undefined ? { httpStatus: outcome.httpStatus } : {}),
        ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
        ...(outcome.reasoningTokens !== undefined
          ? { reasoningTokens: outcome.reasoningTokens }
          : {}),
        ...(declaredPiLevels ? { declaredSupported: declaredPiLevels.has(level) } : {}),
      });
    }

    // Opt-in deep probes. Both run after the level loop so a budget-starved
    // main probe never blocks them, and both charge the same budget store —
    // the default probe under the pseudo-level "off", the enum probe under
    // "enum" — so 24h totals stay bounded.
    if (options.probeDefaultEffort && apiKey && levels.length > 0) {
      const defaultProbe = await probeDefaultEffort(model, levels, apiKey, probeText, timeoutMs, {
        evidence,
        maxTokens: options.defaultProbeMaxTokens ?? DEFAULT_PROBE_MAX_TOKENS,
      });
      if (defaultProbe) {
        defaultProbes.push(defaultProbe);
      }
    }
    if (options.probeErrorEnum && apiKey) {
      const enumProbe = await probeErrorEnum(model, apiKey, probeText, timeoutMs, evidence);
      errorEnumProbes.push(enumProbe);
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
    declarations,
    ...(defaultProbes.length > 0 ? { defaultProbes } : {}),
    ...(errorEnumProbes.length > 0 ? { errorEnumProbes } : {}),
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
  /** Reasoning tokens the reply reported, when the provider breaks them out. */
  reasoningTokens?: number;
  /** Total output tokens; at/above the cap means the count is a lower bound. */
  outputTokens?: number;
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
  maxTokens = 256,
): Promise<ProbeOutcome> {
  return probeOnce(model, level, apiKey, probeText, timeoutMs, maxTokens);
}

/** One model call. `level === undefined` sends no reasoning effort at all. */
async function probeOnce(
  model: Model<Api>,
  level: PiThinkingLevel | undefined,
  apiKey: string,
  probeText: string,
  timeoutMs: number,
  maxTokens: number,
): Promise<ProbeOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const options: Parameters<typeof piAiStreamFn>[2] = {
      apiKey,
      ...(level !== undefined ? { reasoning: level } : {}),
      maxTokens,
      signal: controller.signal,
    };
    // pi-ai fills an omitted effort in from the model's off-entry (or "none"),
    // so a genuinely bare request strips whatever effort fields the adapter
    // wrote — the probe measures the provider's default, not the mapping.
    const stream = await (level === undefined ? bareRequestStreamFn() : piAiStreamFn)(
      model,
      {
        messages: [
          { role: "user", content: [{ type: "text", text: probeText }], timestamp: Date.now() },
        ] as never,
      },
      options,
    );
    let finalMessage:
      | {
          stopReason?: string;
          errorMessage?: string;
          usage?: { reasoning?: number; output?: number };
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
    const reasoningTokens = message.usage?.reasoning;
    const outputTokens = message.usage?.output;
    const hasReasoningTokens = (reasoningTokens ?? 0) > 0;
    return {
      status: hasReasoningTokens ? "proven" : "accepted",
      detail: hasReasoningTokens
        ? "reasoning tokens observed"
        : "no reasoning tokens in probe reply",
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
    };
  } catch (error) {
    return { status: "error", detail: String(error).slice(0, DETAIL_MAX_CHARS) };
  } finally {
    clearTimeout(timer);
  }
}

/** The reasoning tokens a probe reply reported, with the cap truncation flag. */
function tokenSample(
  outcome: ProbeOutcome,
  maxTokens: number,
): { tokens: number; censored: boolean } | undefined {
  if (outcome.status === "error" || outcome.status === "rejected") {
    return undefined;
  }
  const tokens = outcome.reasoningTokens ?? 0;
  return { tokens, censored: (outcome.outputTokens ?? 0) >= maxTokens };
}

/**
 * Default-effort probe: which supported level does "send no effort" behave
 * like? One request without an effort plus one per level, all with a large
 * output cap, compared by reasoning-token counts. Statistical by design —
 * the output names the closest level, never asserts equivalence.
 */
async function probeDefaultEffort(
  model: Model<Api>,
  levels: PiThinkingLevel[],
  apiKey: string,
  probeText: string,
  timeoutMs: number,
  params: { evidence: ThinkingEvidenceStore; maxTokens: number },
): Promise<DefaultProbeReport | undefined> {
  const { evidence, maxTokens } = params;
  if (evidence.probeBudgetRemaining(model.provider, model.id, DEFAULT_PROBE_LEVEL) <= 0) {
    return undefined;
  }
  await evidence.recordProbeAttempt(model.provider, model.id, DEFAULT_PROBE_LEVEL);
  const defaultOutcome = await probeOnce(model, undefined, apiKey, probeText, timeoutMs, maxTokens);
  const defaultSample = tokenSample(defaultOutcome, maxTokens);
  if (!defaultSample) {
    return undefined;
  }
  const perLevel: DefaultProbeReport["perLevel"] = [];
  for (const level of levels) {
    if (evidence.probeBudgetRemaining(model.provider, model.id, level) <= 0) {
      continue;
    }
    await evidence.recordProbeAttempt(model.provider, model.id, level);
    const outcome = await probeOnce(model, level, apiKey, probeText, timeoutMs, maxTokens);
    const sample = tokenSample(outcome, maxTokens);
    if (sample) {
      perLevel.push({
        level,
        reasoningTokens: sample.tokens,
        ...(sample.censored ? { censored: true } : {}),
      });
    }
  }
  const comparable = perLevel.filter((entry) => !entry.censored);
  const base = defaultSample.censored ? undefined : defaultSample.tokens;
  let closest: DefaultProbeReport["closest"];
  if (base !== undefined && comparable.length > 0) {
    const best = comparable.reduce((acc, entry) =>
      Math.abs(entry.reasoningTokens - base) / Math.max(base, 1) <
      Math.abs(acc.reasoningTokens - base) / Math.max(base, 1)
        ? entry
        : acc,
    );
    closest = {
      level: best.level,
      deltaRatio: Math.abs(best.reasoningTokens - base) / Math.max(base, 1),
    };
  }
  return {
    provider: model.provider,
    modelId: model.id,
    defaultReasoningTokens: defaultSample.tokens,
    ...(defaultSample.censored ? { defaultCensored: true } : {}),
    perLevel,
    ...(closest ? { closest } : {}),
    n: comparable.length,
  };
}

/** Legal-value fragments an endpoint's validation error may list. */
const ENUM_LIST_PATTERN =
  /(?:must be one of|supported values? (?:are|include)|allowed values? (?:are|include))[:\s]+(.+)$/i;

/**
 * Error-enum probe: one deliberately invalid effort. A 400/422 whose message
 * names the thinking parameter and lists legal values yields the list;
 * everything else reports honestly that nothing could be enumerated.
 */
async function probeErrorEnum(
  model: Model<Api>,
  apiKey: string,
  probeText: string,
  timeoutMs: number,
  evidence: ThinkingEvidenceStore,
): Promise<ErrorEnumProbeReport> {
  if (evidence.probeBudgetRemaining(model.provider, model.id, ENUM_PROBE_LEVEL) <= 0) {
    return { provider: model.provider, modelId: model.id, status: "error", detail: "budget" };
  }
  await evidence.recordProbeAttempt(model.provider, model.id, ENUM_PROBE_LEVEL);
  const outcome = await probeOnce(
    enumProbeModel(model),
    "minimal",
    apiKey,
    probeText,
    timeoutMs,
    256,
  );
  if (outcome.status === "rejected") {
    const detail = outcome.detail ?? "";
    const match = ENUM_LIST_PATTERN.exec(detail);
    if (match?.[1]) {
      const values = match[1]
        .split(/[,，、/|]+/u)
        .map((value) => value.trim().replace(/^["'`[\]]+|["'`\]]+$/gu, ""))
        .filter((value) => /^[a-z0-9][a-z0-9._-]{0,23}$/i.test(value));
      if (values.length > 0) {
        return { provider: model.provider, modelId: model.id, status: "enumerated", values };
      }
    }
    return { provider: model.provider, modelId: model.id, status: "unenumerable", detail };
  }
  if (outcome.status === "accepted" || outcome.status === "proven") {
    return {
      provider: model.provider,
      modelId: model.id,
      status: "accepted-invalid",
      detail: "the endpoint answered 200 for an invalid effort; nothing to enumerate",
    };
  }
  return { provider: model.provider, modelId: model.id, status: "error", detail: outcome.detail };
}

/** CLI/JSON shape for `kaijibot thinking-levels refresh --json`. */
export function reportToJson(report: RefreshReport): string {
  return JSON.stringify(report, null, 2);
}

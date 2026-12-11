/**
 * Capability-driven downgrade for thinking levels a real endpoint refused.
 *
 * The runner already retries an unsupported thinking level within the run
 * (src/agents/pi-embedded-helpers/thinking.ts). That picker is hardcoded to
 * "minimal"/"off" heuristics. This module answers the same question from the
 * model's capability ladder instead, and records the rejection with a TTL so
 * the level is hidden until re-verified (docs/auto-thinking-levels.md §5).
 *
 * Wired from the runner's retry call sites; behavior changes only when the
 * auto flag is active (the call site decides).
 */

import type { ThinkingCapability } from "./capability.js";
import type { ThinkingEvidenceStore } from "./evidence.js";
import { PI_LEVEL_ORDER, snapPiLevel, type PiModelThinkingLevel } from "./tiers.js";

export interface ThinkingDowngradeDecision {
  /** The pi level to retry with. */
  level: PiModelThinkingLevel;
  /** The level that was refused. */
  from: string;
  reason: "capability-ladder" | "declared-supported-values" | "thinking-off-fallback";
}

/**
 * Whether an error message looks like a thinking-parameter rejection.
 * Self-contained on purpose: src/agents/pi-embedded-helpers/errors.ts cannot
 * be imported from src/agent-engine (layer direction).
 */
export function isThinkingLevelRejectionMessage(message: string | undefined): boolean {
  const raw = message?.trim();
  if (!raw) {
    return false;
  }
  return /reasoning is (mandatory|required)|requires reasoning|reasoning …? cannot be disabled|thinking.*(not supported|unsupported)|(reasoning|thinking|effort).{0,40}(not supported|unsupported|invalid)/i.test(
    raw,
  );
}

function lowerSupportedLevels(capability: ThinkingCapability): PiModelThinkingLevel[] {
  return capability.supportedLevels.filter((level) => level !== "off");
}

/**
 * Pick the downgrade for a refused level.
 *
 * Order: (1) a "supported values are" list in the error, first untried value
 * that the ladder also accepts; (2) the nearest strictly-lower supported
 * level; (3) thinking-off when the model allows it and it was not tried;
 * (4) undefined (give up — the caller keeps its existing fallbacks).
 */
export function pickCapabilityDowngrade(params: {
  capability: ThinkingCapability;
  attempted: ReadonlySet<string>;
  errorMessage?: string;
}): ThinkingDowngradeDecision | undefined {
  const { capability, attempted } = params;
  const attemptedList = [...attempted];
  const refused = attemptedList[attemptedList.length - 1] ?? capability.defaultLevel;

  const declared = extractSupportedValues(params.errorMessage);
  for (const entry of declared) {
    if (attempted.has(entry)) {
      continue;
    }
    const snapped = snapPiLevel(entry, capability.supportedLevels);
    if (snapped && !attempted.has(snapped)) {
      return { level: snapped, from: refused, reason: "declared-supported-values" };
    }
  }

  // strictly lower than the refused level, nearest first (descending ladder)
  const candidates = lowerSupportedLevels(capability)
    .filter((level) => !attempted.has(level))
    .toReversed();
  const refusedPos = (PI_LEVEL_ORDER as readonly string[]).indexOf(refused);
  const lower = candidates.filter(
    (level) => (PI_LEVEL_ORDER as readonly string[]).indexOf(level) < refusedPos,
  );
  if (lower.length > 0) {
    // `lower` is descending by ladder order, so the head is the nearest
    // supported level strictly below the refused one.
    return { level: lower[0], from: refused, reason: "capability-ladder" };
  }

  if (capability.canTurnOff && !attempted.has("off")) {
    return { level: "off", from: refused, reason: "thinking-off-fallback" };
  }
  return undefined;
}

function extractSupportedValues(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const match =
    raw.match(/supported values are:\s*([^\n.]+)/i) ?? raw.match(/supported values:\s*([^\n.]+)/i);
  if (!match?.[1]) {
    return [];
  }
  const quoted = Array.from(match[1].matchAll(/['"]([^'"]+)['"]/g)).map((entry) =>
    entry[1]?.trim(),
  );
  if (quoted.length > 0) {
    return quoted.filter((entry): entry is string => Boolean(entry));
  }
  return match[1]
    .split(/,|\band\b/gi)
    .map((entry) => entry.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "").trim())
    .filter(Boolean);
}

/** Record a thinking-level rejection (with TTL) when the message matches. */
export async function recordThinkingRejection(
  store: ThinkingEvidenceStore | undefined,
  params: {
    provider: string;
    modelId: string;
    level: string;
    errorMessage?: string;
    httpStatus?: number;
  },
): Promise<boolean> {
  if (!store || !isThinkingLevelRejectionMessage(params.errorMessage)) {
    return false;
  }
  const providerCode = params.errorMessage?.match(/code[:\s]*(\d{3,5})/i)?.[1];
  await store.recordRejection(params.provider, params.modelId, params.level, {
    httpStatus: params.httpStatus,
    providerCode,
  });
  return true;
}

/**
 * The runner's retry call sites: pick the capability-driven downgrade when the
 * auto flag is active (capability provided), recording the rejection with a
 * TTL. Without a capability (flag off) this returns undefined and the caller
 * keeps its pre-existing static ladder — flag-off behavior is byte-identical.
 *
 * A downgrade decision requires actual rejection evidence: the retry sites
 * also run after successful attempts (no assistant error message), where the
 * legacy pickFallbackThinkingLevel returned undefined and the run must NOT be
 * rerun. Without this guard every successful flag-on turn would be executed
 * twice (observed in the think-b-auto eval arm, 2026-12-11).
 */
export async function maybeCapabilityThinkingFallback(params: {
  capability?: ThinkingCapability;
  evidence?: ThinkingEvidenceStore;
  provider: string;
  modelId: string;
  message?: string;
  attempted: ReadonlySet<string>;
}): Promise<
  { level: PiModelThinkingLevel; reason: ThinkingDowngradeDecision["reason"] } | undefined
> {
  if (!params.capability || !isThinkingLevelRejectionMessage(params.message)) {
    return undefined;
  }
  const pick = pickCapabilityDowngrade({
    capability: params.capability,
    attempted: params.attempted,
    errorMessage: params.message,
  });
  if (!pick) {
    return undefined;
  }
  await recordThinkingRejection(params.evidence, {
    provider: params.provider,
    modelId: params.modelId,
    level: pick.from,
    errorMessage: params.message,
  });
  return { level: pick.level, reason: pick.reason };
}

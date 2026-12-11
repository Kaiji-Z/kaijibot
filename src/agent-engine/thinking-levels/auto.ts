/**
 * Turn-level auto thinking resolution: route the user turn to a canonical
 * tier, then translate the tier onto what this model actually accepts.
 *
 * This is the single seam the reply path needs (src/auto-reply wiring).
 * Primitives only — no config or auto-reply imports — so the thinking-levels
 * module stays engine-side. Flag handling lives here too: a flag-off turn
 * never reaches the router (it takes the legacy "adaptive" semantic, which is
 * what pre-change normalizeThinkLevel produced for the "auto" string), and an
 * unresolvable capability degrades conservatively (tier as-is = today's
 * pass-through behavior).
 */

import { resolveRequestThinking, resolveThinkingCapability } from "./capability.js";
import type { ThinkingEvidenceStore } from "./evidence.js";
import { routeThinkingTier } from "./router.js";
import {
  isPiModelThinkingLevel,
  thinkLevelForPiLevel,
  type PiThinkingLevel,
  type ThinkingTier,
} from "./tiers.js";

/** A concrete user-facing level — ThinkLevel minus "auto" itself. */
export type ResolvedAutoThinkLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "adaptive";

export interface AutoThinkingDecision {
  tier: ThinkingTier;
  signals: string[];
  reason: string;
  /** The concrete pi level the turn starts on. */
  piLevel: PiThinkingLevel;
  /** The user-facing spelling of that level ("max" is spelled "xhigh"). */
  level: ResolvedAutoThinkLevel;
  /** True when the model's declared tierMap chose the level (e.g. GLM-5.3). */
  tierMapped: boolean;
  /** Capability layer that answered ("runtime-evidence" | "catalog" | "fallback"). */
  source: string;
}

export interface AutoThinkLevelResult {
  level: ResolvedAutoThinkLevel;
  /** Present only when the flag is on (undefined = legacy fallback path). */
  decision: AutoThinkingDecision | undefined;
}

/**
 * pi level → user-facing level. pi "max" is not a user level; thinkLevelForPiLevel
 * spells it "xhigh" and the model's own levelMap sends xhigh to the same wire
 * effort, so the request bytes are identical. Unknown levels degrade to the
 * conservative "adaptive" semantic.
 */
function piToThinkLevel(piLevel: string): ResolvedAutoThinkLevel {
  return isPiModelThinkingLevel(piLevel)
    ? (thinkLevelForPiLevel(piLevel) as ResolvedAutoThinkLevel)
    : "adaptive";
}

/**
 * Whether this turn is a genuine user turn — the only turns the tier router
 * may see (goal M3: heartbeats, proactive deliveries, cron, inter-session and
 * internal-system turns keep the legacy `adaptive` semantic).
 *
 * The reply path distinguishes them with the run trigger (heartbeat vs user,
 * see agent-runner-execution.ts) and the input provenance kind
 * (src/sessions/input-provenance.ts): provenance undefined means a direct
 * channel message from a user.
 */
export function isUserTurnForAutoThinking(input: {
  isHeartbeat?: boolean;
  provenanceKind?: "external_user" | "inter_session" | "internal_system" | undefined;
}): boolean {
  if (input.isHeartbeat === true) {
    return false;
  }
  if (input.provenanceKind === "internal_system" || input.provenanceKind === "inter_session") {
    return false;
  }
  return true;
}

/**
 * The runner entry boundary (src/agents/pi-embedded-runner/run.ts): the reply
 * path resolves "auto" itself before reaching the loop, so an "auto" that
 * still arrives here comes from a non-reply entry point (cron, CLI send,
 * subagents, session patches). Those keep the legacy "adaptive" semantic —
 * the tier router is reply-path-only — regardless of the auto flag.
 */
export function resolveRunnerEntryThinkLevel<T extends string>(level: T): T {
  return level === "auto" ? ("adaptive" as T) : level;
}

export function resolveAutoThinkLevelForTurn(params: {
  autoEnabled: boolean;
  userTurn?: boolean | undefined;
  text: string;
  provider: string;
  modelId: string;
  prevTurnTier?: ThinkingTier | undefined;
  evidence?: ThinkingEvidenceStore | undefined;
}): AutoThinkLevelResult {
  if (!params.autoEnabled || params.userTurn === false) {
    // Flag-off, or a non-user turn (heartbeat / cron / system): the legacy
    // semantic of the "auto" string. No decision is recorded either way.
    return { level: "adaptive", decision: undefined };
  }

  const routed = routeThinkingTier({
    text: params.text,
    prevTurnTier: params.prevTurnTier,
  });
  const capability = resolveThinkingCapability({
    provider: params.provider,
    modelId: params.modelId,
    evidence: params.evidence,
  });
  const requested = resolveRequestThinking(capability, routed.tier, { mode: "auto" });
  // A tier request always lands on a concrete level; the "off" shape only
  // fires for undefined/off requests, which a tier never is.
  const piLevel: PiThinkingLevel =
    requested.level === "off" ? capability.defaultLevel : requested.level;
  const level = piToThinkLevel(piLevel);
  const tierMapped =
    capability.tierMap?.[routed.tier] !== undefined &&
    capability.tierMap?.[routed.tier] === piLevel;
  return {
    level,
    decision: {
      tier: routed.tier,
      signals: routed.signals,
      reason: routed.reason,
      piLevel,
      level,
      tierMapped,
      source: capability.source,
    },
  };
}

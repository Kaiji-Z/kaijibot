/**
 * Turn-level auto thinking resolution: route the user turn to a canonical
 * tier, then translate the tier onto what this model actually accepts.
 *
 * This is the single seam the reply path needs (src/auto-reply wiring).
 * Primitives only — no config or auto-reply imports — so the thinking-levels
 * module stays engine-side. Turn handling lives here too: only a user turn is
 * routed; with the router switched off a turn takes the legacy "adaptive"
 * semantic (what pre-change normalizeThinkLevel produced for the "auto"
 * string); a non-user turn keeps its caller's pre-auto level; and an
 * unresolvable capability degrades conservatively (tier as-is = the
 * pass-through behavior).
 */

import type { Api, Model } from "@earendil-works/pi-ai/compat";
import {
  resolveRequestThinking,
  resolveThinkingCapability,
  type ThinkingSourceDeclaration,
} from "./capability.js";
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
  /** The concrete pi level the turn starts on ("off" when the model cannot reason). */
  piLevel: PiThinkingLevel | "off";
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
 * internal-system turns keep the level they ran at before auto existed).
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
 * path resolves "auto" per turn before reaching the loop, and the callers
 * that cannot route (cron, CLI send, subagents, session compaction) resolve
 * their default with a resolver that treats "auto" as not configured — so an
 * "auto" that still arrives here is a leftover from some other path (a job or
 * spawn parameter typed as "auto"). It takes the legacy "adaptive" semantic
 * regardless of the auto flag.
 */
export function resolveRunnerEntryThinkLevel<T extends string>(level: T): T {
  return level === "auto" ? ("adaptive" as T) : level;
}

export function resolveAutoThinkLevelForTurn(params: {
  autoEnabled: boolean;
  userTurn?: boolean | undefined;
  /**
   * What a non-user turn ran at before "auto" existed (the config, else the
   * model capability). When given, a non-user turn returns it instead of the
   * legacy "adaptive" semantic: heartbeat / proactive / system turns have no
   * user text to route and must not be raised by "auto" becoming the user-turn
   * default (docs/auto-thinking-levels.md §5, rule 6).
   */
  nonUserLevel?: ResolvedAutoThinkLevel | undefined;
  text: string;
  provider: string;
  modelId: string;
  /** The resolved pi Model; falls back to the pi-ai catalog when omitted. */
  model?: Model<Api> | undefined;
  /**
   * Whether the model reasons, for a caller that only holds a gateway
   * catalog entry. Given, it decides the "cannot reason" check instead of
   * the pi Model's own flag.
   */
  modelReasoning?: boolean | undefined;
  prevTurnTier?: ThinkingTier | undefined;
  evidence?: ThinkingEvidenceStore | undefined;
  /** A per-host declaration (e.g. OpenRouter's models API); consulted only where the catalog map is silent. */
  sourceDeclaration?: ThinkingSourceDeclaration | undefined;
}): AutoThinkLevelResult {
  if (params.userTurn === false) {
    // A non-user turn (heartbeat / proactive delivery / system provenance):
    // no decision is recorded either way.
    if (params.nonUserLevel !== undefined) {
      return { level: params.nonUserLevel, decision: undefined };
    }
    return { level: "adaptive", decision: undefined };
  }
  if (!params.autoEnabled) {
    // Router switched off: the legacy semantic of the "auto" string.
    return { level: "adaptive", decision: undefined };
  }

  const routed = routeThinkingTier({
    text: params.text,
    prevTurnTier: params.prevTurnTier,
  });
  const capability = resolveThinkingCapability({
    provider: params.provider,
    modelId: params.modelId,
    model: params.model,
    reasoning: params.modelReasoning,
    evidence: params.evidence,
    sourceDeclaration: params.sourceDeclaration,
  });
  // A model that cannot reason at all has nothing to route: every tier is
  // "off", which is also the level it ran at before auto existed. The tier is
  // still recorded so /status and the log show where the turn would land.
  if (!capability.canThink) {
    return {
      level: "off",
      decision: {
        tier: routed.tier,
        signals: routed.signals,
        reason: `${routed.reason}; the model does not reason, so the turn runs at off`,
        piLevel: "off",
        level: "off",
        tierMapped: false,
        source: capability.source,
      },
    };
  }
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

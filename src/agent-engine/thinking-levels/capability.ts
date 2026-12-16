/**
 * The single source of truth for "what thinking levels does this model
 * support, at what default, and how does a canonical tier map onto the wire".
 *
 * Priority (docs/auto-thinking-levels.md §5, frozen):
 *   runtime evidence (400 rejections with TTL, probe acceptances)
 *   > built-in catalog (the resolved pi Model's thinkingLevelMap — plugin
 *     manifests and models.json overrides are merged there by the registry,
 *     plus the plugin hooks below)
 *   > conservative fallback = today's behavior (every level passes through)
 *
 * Consumers: the auto-thinking routing (router.ts), the downgrade retry
 * (downgrade.ts), the refresh probe (refresh.ts), and the offered /think
 * levels. This module resolves; provider plugins keep owning how the effort
 * is written onto the wire (their wrapStreamFn hooks — an unknown wire format
 * stays a pass-through and is logged, never invented here).
 */

import { getModel } from "@earendil-works/pi-ai/compat";
import type { Model, Api } from "@earendil-works/pi-ai/compat";
import type { ThinkingEvidenceStore } from "./evidence.js";
import {
  deriveCanTurnOff,
  deriveSupportedLevels,
  isPiModelThinkingLevel,
  snapPiLevel,
  tierAsPiLevel,
  TIER_ORDER,
  type PiModelThinkingLevel,
  type PiThinkingLevel,
  type ThinkingTier,
} from "./tiers.js";

export type ThinkingCapabilitySource = "runtime-evidence" | "catalog" | "fallback";

export interface ThinkingCapability {
  provider: string;
  modelId: string;
  /** pi levels usable on this model, ladder order ascending. */
  supportedLevels: PiModelThinkingLevel[];
  /** The level a request lands on when nothing else is said. */
  defaultLevel: PiThinkingLevel;
  /** Whether thinking can be switched off on this model. */
  canTurnOff: boolean;
  /** Where the answer came from (highest layer that contributed a constraint). */
  source: ThinkingCapabilitySource;
  /**
   * False when the resolved model is known not to reason at all. Such a model
   * has nothing to route: every tier stays "off", the level it ran at before
   * auto existed (unknown models are not assumed either way).
   */
  canThink: boolean;
  /** pi levels hidden by an unexpired runtime rejection. */
  rejectedLevels: string[];
  /**
   * Canonical-tier → pi level map consulted ONLY by the auto router. Declared
   * per model family from vendor guidance; explicit /think requests never see
   * it, so flag-off behavior stays untouched.
   */
  tierMap?: Partial<Record<ThinkingTier, PiThinkingLevel>>;
}

export interface ThinkingCapabilityParams {
  provider: string;
  modelId: string;
  /** The resolved pi Model; falls back to the pi-ai catalog when omitted. */
  model?: Model<Api>;
  /**
   * Whether the model reasons, for a caller that only holds a catalog entry
   * (the gateway model catalog). Given, it decides `canThink` instead of the
   * pi Model's own flag, which needs the model to be in the pi-ai catalog.
   */
  reasoning?: boolean;
  evidence?: ThinkingEvidenceStore;
  /** Plugin policy hooks (same shapes as src/plugins/types.ts). */
  hooks?: {
    supportsXHighThinking?: (context: { provider: string; modelId: string }) => boolean | undefined;
    isBinaryThinking?: (context: { provider: string; modelId: string }) => boolean | undefined;
    resolveDefaultThinkingLevel?: (context: {
      provider: string;
      modelId: string;
    }) => string | undefined;
  };
}

const FALLBACK_LADDER: PiModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

/**
 * Canonical-tier maps for families whose vendor guidance names a deep effort
 * above plain "high" for hard tasks. Declared from official docs, cited in
 * docs/auto-thinking-levels.md §2/§3; the auto router is the only consumer.
 *
 * GLM-5.3 family (forced thinking, ladder low/high/max): Zhipu recommends max
 * for complex coding work and ships high as the mid effort (§2.7).
 */
const BUILTIN_TIER_MAPS: {
  match: (provider: string, modelId: string) => boolean;
  tiers: Partial<Record<ThinkingTier, PiThinkingLevel>>;
}[] = [
  {
    match: (provider, modelId) => provider === "zai" && /^glm-5\.3/i.test(modelId),
    tiers: { low: "low", medium: "high", high: "max" },
  },
];

function builtinTierMap(
  provider: string,
  modelId: string,
): Partial<Record<ThinkingTier, PiThinkingLevel>> | undefined {
  return BUILTIN_TIER_MAPS.find((entry) => entry.match(provider, modelId))?.tiers;
}

export function resolveThinkingCapability(params: ThinkingCapabilityParams): ThinkingCapability {
  const provider = params.provider.trim();
  const modelId = params.modelId.trim();
  const model = params.model ?? safeGetModel(provider, modelId);

  const levelMap = model?.thinkingLevelMap as Record<string, string | null | undefined> | undefined;
  const rejectedLevels = params.evidence
    ? params.evidence.activeRejections(provider, modelId).map((r) => r.level)
    : [];

  const hasCatalog = Boolean(levelMap) || Boolean(model);
  const supportedLevels = hasCatalog
    ? deriveSupportedLevels(levelMap, rejectedLevels)
    : FALLBACK_LADDER.filter((level) => !rejectedLevels.includes(level));

  const canTurnOff = hasCatalog ? deriveCanTurnOff(levelMap) : true;

  const defaultLevel = resolveDefaultLevel({
    modelId,
    levelMap,
    hooks: params.hooks,
    supportedLevels,
  });

  const source: ThinkingCapabilitySource =
    rejectedLevels.length > 0 ? "runtime-evidence" : hasCatalog ? "catalog" : "fallback";

  return {
    provider,
    modelId,
    supportedLevels,
    defaultLevel,
    canTurnOff,
    source,
    canThink: (params.reasoning ?? model?.reasoning) !== false,
    rejectedLevels,
    tierMap: builtinTierMap(provider, modelId),
  };
}

function safeGetModel(provider: string, modelId: string): Model<Api> | undefined {
  if (!provider || !modelId) {
    return undefined;
  }
  try {
    return getModel(provider as never, modelId as never) ?? undefined;
  } catch {
    return undefined;
  }
}

function resolveDefaultLevel(args: {
  modelId: string;
  levelMap: Record<string, string | null | undefined> | undefined;
  hooks: ThinkingCapabilityParams["hooks"];
  supportedLevels: PiModelThinkingLevel[];
}): PiThinkingLevel {
  const { modelId, levelMap, hooks, supportedLevels } = args;
  const hookLevel = hooks?.resolveDefaultThinkingLevel?.({ provider: "", modelId }) ?? undefined;
  if (hookLevel && isPiModelThinkingLevel(hookLevel)) {
    const snapped = snapPiLevel(hookLevel, supportedLevels);
    if (snapped && snapped !== "off") {
      return snapped;
    }
  }
  // Models that always think run at the effort their off-entry names.
  const offEffort = levelMap?.off;
  if (typeof offEffort === "string") {
    return (isPiModelThinkingLevel(offEffort) ? offEffort : "low") as PiThinkingLevel;
  }
  const snappedDefault = snapPiLevel("medium", supportedLevels);
  return (
    snappedDefault && snappedDefault !== "off" ? snappedDefault : "medium"
  ) as PiThinkingLevel;
}

/**
 * Resolve one requested thinking value onto this model.
 *
 * Accepts canonical tiers, pi levels, and "adaptive". "adaptive" on a model
 * without native adaptive reasoning resolves to the model's default level —
 * never "off" (the wire must not silently disable thinking). Unknown values
 * snap onto the supported ladder; "off" passes through only when the model
 * can turn thinking off.
 *
 * `mode: "auto"` lets canonical tiers consult the declared tierMap (e.g. the
 * GLM-5.3 family maps high → max); explicit mode — the flag-off path — never
 * does, so /think requests behave byte-identically to before.
 */
export function resolveRequestThinking(
  capability: ThinkingCapability,
  requested: ThinkingTier | PiModelThinkingLevel | "adaptive" | undefined,
  options: { mode?: "auto" | "explicit" } = {},
): { level: PiThinkingLevel; requested: string; snapped: boolean } | { level: "off" } {
  if (requested === undefined || requested === "off") {
    if (capability.canTurnOff) {
      return { level: "off" };
    }
    return { level: capability.defaultLevel, requested: requested ?? "off", snapped: false };
  }
  if (requested === "adaptive") {
    return { level: capability.defaultLevel, requested, snapped: false };
  }
  const requestedLevel = tierAsPiLevel(requested as ThinkingTier);
  const isTier =
    requestedLevel === "low" || requestedLevel === "medium" || requestedLevel === "high";
  if (options.mode === "auto" && isTier) {
    const tierLevel = capability.tierMap?.[requested as ThinkingTier];
    if (tierLevel && !capability.rejectedLevels.includes(tierLevel)) {
      return { level: tierLevel, requested, snapped: false };
    }
  }
  if (capability.supportedLevels.includes(requestedLevel as PiModelThinkingLevel)) {
    return { level: requestedLevel, requested, snapped: false };
  }
  const snapped = snapPiLevel(requestedLevel, capability.supportedLevels);
  if (!snapped || snapped === "off") {
    return { level: capability.defaultLevel, requested, snapped: true };
  }
  return { level: snapped as PiThinkingLevel, requested, snapped: true };
}

/**
 * The canonical tier a pi level stands for on this model. The declared tierMap
 * decides first — GLM-5.3 runs tier medium at pi "high", so reading the level
 * alone would call it the top tier — and levels the map does not name fall back
 * to the coarse reading (xhigh/max are the top tier). "off" and unknown levels
 * have no tier.
 */
export function tierForPiLevel(
  capability: Pick<ThinkingCapability, "tierMap">,
  level: string,
): ThinkingTier | undefined {
  for (const tier of TIER_ORDER) {
    if (capability.tierMap?.[tier] === level) {
      return tier;
    }
  }
  switch (level) {
    case "minimal":
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "high":
    case "xhigh":
    case "max":
      return "high";
    default:
      return undefined;
  }
}

/** The wire effort the model's map names for a pi level (absent key → pass-through). */
export function wireEffortForLevel(
  model: Model<Api> | undefined,
  level: PiThinkingLevel,
): string | undefined {
  const map = model?.thinkingLevelMap as Record<string, string | null | undefined> | undefined;
  const mapped = map?.[level];
  if (typeof mapped === "string") {
    return mapped;
  }
  return mapped === null ? undefined : level;
}

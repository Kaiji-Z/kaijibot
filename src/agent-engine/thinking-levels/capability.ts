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
  PI_LEVEL_ORDER,
  snapPiLevel,
  tierAsPiLevel,
  TIER_ORDER,
  type PiModelThinkingLevel,
  type PiThinkingLevel,
  type ThinkingTier,
} from "./tiers.js";

export type ThinkingCapabilitySource = "runtime-evidence" | "catalog" | "declaration" | "fallback";

/** What the wire does with an effort value outside the model's supported set. */
export type UnsupportedThinkingBehaviour = "reject" | "map" | "unknown";

/**
 * A per-host declaration of a model's reasoning control, as an aggregator
 * publishes it (OpenRouter's GET /api/v1/models `reasoning` object). Strictly
 * below the catalog map: a pi Model with a thinkingLevelMap outranks it.
 */
export type ThinkingSourceDeclaration = {
  /** Wire effort names the host accepts; null = the host accepts any name. */
  supportedEfforts?: readonly string[] | null;
  /** The effort the model runs at when the request omits one. */
  defaultEffort?: string;
  /** True when reasoning cannot be turned off on this host. */
  mandatory?: boolean;
  /** Documented behaviour for effort values outside the supported set. */
  unsupportedBehaviour?: Exclude<UnsupportedThinkingBehaviour, "unknown">;
  /** Documented request-value → actual-value mapping, when the host remaps. */
  remap?: Record<string, string>;
};

/** Wire effort name → pi ladder level ("none" is a disable, not a ladder level). */
const DECLARED_EFFORT_TO_PI_LEVEL: Record<string, PiModelThinkingLevel> = {
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/**
 * The pi levels a host declaration names, ladder-ascending. "none" maps to
 * disabling, which the effort ladder never contains (canTurnOff owns it), so
 * it is dropped here.
 */
export function declaredEffortsToPiLevels(efforts: readonly string[]): PiModelThinkingLevel[] {
  const mapped = new Set<string>();
  for (const effort of efforts) {
    const level = DECLARED_EFFORT_TO_PI_LEVEL[effort.trim().toLowerCase()];
    if (level) {
      mapped.add(level);
    }
  }
  return PI_LEVEL_ORDER.filter(
    (level) => level !== "off" && mapped.has(level),
  ) as PiModelThinkingLevel[];
}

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
  /** Where defaultLevel came from, when it is not the medium fallback. */
  defaultLevelSource?: "hook" | "catalog-off" | "declaration";
  /**
   * Documented behaviour for an effort outside the supported set (reject =
   * HTTP 400, map = silently remapped). Present only when documentation names
   * the dialect; "unknown" is omitted.
   */
  unsupportedBehaviour?: UnsupportedThinkingBehaviour;
  /** Documented request-value → actual-value remap, when the dialect maps. */
  remap?: Record<string, string>;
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
  /**
   * A per-host declaration (e.g. OpenRouter's models API `reasoning` object).
   * Consulted only where the catalog map is silent: supportedLevels when the
   * model carries no thinkingLevelMap, canTurnOff and defaultLevel likewise.
   */
  sourceDeclaration?: ThinkingSourceDeclaration;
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

/**
 * Documented wire dialects: what a provider does with an effort value outside
 * the model's supported set. Sources cited in docs/auto-thinking-levels.md §2
 * (fetched 2026-12-16/17): the GLM-5.3/5.4 family rejects unknown efforts
 * with an error; DeepSeek V4 and Alibaba's Qwen4 silently remap per published
 * tables. Provider plugins keep owning the wire write — this table is
 * descriptive metadata for the capability layer and the refresh report.
 */
const BUILTIN_WIRE_DIALECTS: {
  match: (provider: string, modelId: string) => boolean;
  unsupportedBehaviour: Exclude<UnsupportedThinkingBehaviour, "unknown">;
  remap?: Record<string, string>;
}[] = [
  {
    match: (provider, modelId) => provider === "zai" && /^glm-5\.[34]/i.test(modelId),
    unsupportedBehaviour: "reject",
  },
  {
    match: (provider, modelId) => provider === "deepseek" && /^deepseek-(flash|v4)/i.test(modelId),
    unsupportedBehaviour: "map",
    remap: { minimal: "low", medium: "high", xhigh: "high", ultra: "max" },
  },
  {
    match: (provider, modelId) =>
      (provider === "qwen" || provider === "modelstudio" || provider === "dashscope") &&
      /^qwen(4|3\.8)/i.test(modelId),
    unsupportedBehaviour: "map",
    remap: { minimal: "low", medium: "high", max: "xhigh" },
  },
];

function builtinWireDialect(
  provider: string,
  modelId: string,
):
  | {
      unsupportedBehaviour: Exclude<UnsupportedThinkingBehaviour, "unknown">;
      remap?: Record<string, string>;
    }
  | undefined {
  return BUILTIN_WIRE_DIALECTS.find((entry) => entry.match(provider, modelId));
}

export function resolveThinkingCapability(params: ThinkingCapabilityParams): ThinkingCapability {
  const provider = params.provider.trim();
  const modelId = params.modelId.trim();
  const model = params.model ?? safeGetModel(provider, modelId);

  const levelMap = model?.thinkingLevelMap as Record<string, string | null | undefined> | undefined;
  const rejectedLevels = params.evidence
    ? params.evidence.activeRejections(provider, modelId).map((r) => r.level)
    : [];

  const declaration = params.sourceDeclaration;
  const hasDeclaredMap = Boolean(levelMap);
  const hasCatalog = Boolean(levelMap) || Boolean(model);
  const declaredLevels =
    declaration && Array.isArray(declaration.supportedEfforts)
      ? declaredEffortsToPiLevels(declaration.supportedEfforts)
      : undefined;
  // A declared effort ladder applies only where the catalog map is silent.
  const supportedLevels = hasDeclaredMap
    ? deriveSupportedLevels(levelMap, rejectedLevels)
    : declaredLevels && declaredLevels.length > 0
      ? declaredLevels.filter((level) => !rejectedLevels.includes(level))
      : hasCatalog
        ? deriveSupportedLevels(undefined, rejectedLevels)
        : FALLBACK_LADDER.filter((level) => !rejectedLevels.includes(level));

  const canTurnOff = hasDeclaredMap
    ? deriveCanTurnOff(levelMap)
    : declaration?.mandatory === true
      ? false
      : deriveCanTurnOff(undefined);

  const defaultLevel = resolveDefaultLevel({
    modelId,
    levelMap,
    hooks: params.hooks,
    supportedLevels,
    declaredDefaultEffort: hasDeclaredMap ? undefined : declaration?.defaultEffort,
  });

  const source: ThinkingCapabilitySource =
    rejectedLevels.length > 0
      ? "runtime-evidence"
      : hasDeclaredMap
        ? "catalog"
        : declaration !== undefined
          ? "declaration"
          : hasCatalog
            ? "catalog"
            : "fallback";

  const dialect = builtinWireDialect(provider, modelId);
  const unsupportedBehaviour: UnsupportedThinkingBehaviour =
    declaration?.unsupportedBehaviour ?? dialect?.unsupportedBehaviour ?? "unknown";
  const remap = declaration?.remap ?? dialect?.remap;

  return {
    provider,
    modelId,
    supportedLevels,
    defaultLevel: defaultLevel.level,
    defaultLevelSource: defaultLevel.source,
    canTurnOff,
    source,
    canThink: (params.reasoning ?? model?.reasoning) !== false,
    rejectedLevels,
    tierMap: builtinTierMap(provider, modelId),
    ...(unsupportedBehaviour !== "unknown" ? { unsupportedBehaviour } : {}),
    ...(remap ? { remap } : {}),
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
  declaredDefaultEffort?: string;
}): { level: PiThinkingLevel; source: "hook" | "catalog-off" | "declaration" | undefined } {
  const { modelId, levelMap, hooks, supportedLevels, declaredDefaultEffort } = args;
  const hookLevel = hooks?.resolveDefaultThinkingLevel?.({ provider: "", modelId }) ?? undefined;
  if (hookLevel && isPiModelThinkingLevel(hookLevel)) {
    const snapped = snapPiLevel(hookLevel, supportedLevels);
    if (snapped && snapped !== "off") {
      return { level: snapped, source: "hook" };
    }
  }
  // Models that always think run at the effort their off-entry names.
  const offEffort = levelMap?.off;
  if (typeof offEffort === "string") {
    return {
      level: (isPiModelThinkingLevel(offEffort) ? offEffort : "low") as PiThinkingLevel,
      source: "catalog-off",
    };
  }
  // The host declaration's default effort (e.g. OpenRouter default_effort).
  // "none" means reasoning-off by default, which this seam cannot express —
  // canTurnOff owns disabling instead.
  if (declaredDefaultEffort && declaredDefaultEffort !== "none") {
    const snapped = snapPiLevel(declaredDefaultEffort, supportedLevels);
    if (snapped && snapped !== "off") {
      return { level: snapped, source: "declaration" };
    }
  }
  const snappedDefault = snapPiLevel("medium", supportedLevels);
  return {
    level: (snappedDefault && snappedDefault !== "off"
      ? snappedDefault
      : "medium") as PiThinkingLevel,
    source: undefined,
  };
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

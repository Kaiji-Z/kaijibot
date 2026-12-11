/**
 * Canonical thinking tiers and pi-ai level snapping.
 *
 * The router (router.ts) speaks three canonical tiers — low / medium / high.
 * A model accepts a provider-specific subset of pi-ai's thinking levels;
 * `thinkingLevelMap` on the resolved pi Model names the wire effort per level
 * (a string), marks a level unsupported (null), or leaves it to pass through
 * (key absent). Resolution order for one requested level:
 *
 *   1. runtime evidence (a 400 rejection hides the level until its TTL ends)
 *   2. the map entry: string → that effort; absent → pass the level through
 *   3. null (unsupported) or evidence-hidden → snap to the nearest supported
 *      level by ladder order, ties toward the cheaper level
 *
 * Nothing here talks to the network or to config; see capability.ts for the
 * composed resolver.
 */

export type ThinkingTier = "low" | "medium" | "high";

export const TIER_ORDER: readonly ThinkingTier[] = ["low", "medium", "high"];

export const PI_LEVEL_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** pi-ai model-level thinking keys (off included). */
export type PiModelThinkingLevel = (typeof PI_LEVEL_ORDER)[number];

/** pi-ai request levels (no "off" — off means "no reasoning option"). */
export type PiThinkingLevel = Exclude<PiModelThinkingLevel, "off">;

export function isPiModelThinkingLevel(value: string): value is PiModelThinkingLevel {
  return (PI_LEVEL_ORDER as readonly string[]).includes(value);
}

function levelPosition(level: string): number {
  const index = (PI_LEVEL_ORDER as readonly string[]).indexOf(level);
  return index >= 0 ? index : PI_LEVEL_ORDER.length;
}

/** The canonical tier expressed as the pi level of the same name. */
export function tierAsPiLevel(tier: ThinkingTier): PiThinkingLevel {
  return tier;
}

/**
 * Snap one pi level onto a supported ladder.
 *
 * `supported` holds pi level names that are usable on this model (the map
 * entry is a string or absent, and no runtime rejection hides it). An unknown
 * requested level snaps to the ladder's floor; equal distance snaps toward the
 * cheaper level. Empty ladder → undefined (caller falls back to its default).
 */
export function snapPiLevel(
  requested: string,
  supported: readonly string[],
): PiModelThinkingLevel | undefined {
  if (supported.length === 0) {
    return undefined;
  }
  if (supported.includes(requested)) {
    return requested as PiModelThinkingLevel;
  }
  const requestedPos = levelPosition(requested);
  let best: PiModelThinkingLevel | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of supported) {
    const distance = Math.abs(levelPosition(candidate) - requestedPos);
    // Ties resolve to the level seen first; `supported` is sorted by
    // PI_LEVEL_ORDER ascending, so the cheaper level wins a tie.
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate as PiModelThinkingLevel;
    }
  }
  return best;
}

/** One step up the canonical tier ladder, capped at high. */
export function nextTierUp(tier: ThinkingTier): ThinkingTier {
  const index = TIER_ORDER.indexOf(tier);
  return TIER_ORDER[Math.min(index + 1, TIER_ORDER.length - 1)];
}

/** One step up the canonical tier ladder, capped at high. (Alias kept for the router's export.) */
export function escalateTier(tier: ThinkingTier): ThinkingTier {
  return nextTierUp(tier);
}

/**
 * The user-facing spelling of a pi level: "max" is spelled "xhigh" — the
 * model's own levelMap sends xhigh to the same wire effort (e.g. zai "max"),
 * so the request bytes are identical.
 */
export function thinkLevelForPiLevel(level: string): string {
  return level === "max" ? "xhigh" : level;
}

/**
 * The supported pi levels of one model, sorted by ladder order.
 *
 * `levelMap` mirrors pi-ai's ThinkingLevelMap: string names the effort, null
 * marks unsupported, an absent key passes through. `rejected` lists levels a
 * runtime 400 hid (TTL filtering happens in the evidence store).
 */
export function deriveSupportedLevels(
  levelMap: Record<string, string | null | undefined> | undefined,
  rejected: readonly string[] = [],
): PiModelThinkingLevel[] {
  const supported: PiModelThinkingLevel[] = [];
  for (const level of PI_LEVEL_ORDER) {
    const mapped = levelMap?.[level];
    if (mapped === null) {
      continue;
    }
    if (rejected.includes(level)) {
      continue;
    }
    supported.push(level);
  }
  return supported;
}

/** Whether the model can switch thinking off: the map does not force effort at off. */
export function deriveCanTurnOff(
  levelMap: Record<string, string | null | undefined> | undefined,
): boolean {
  return typeof levelMap?.off !== "string";
}

/**
 * In-turn escalation (goal M4): consecutive tool failures raise the thinking
 * tier for the next step — only up, at most maxEscalations per run, capped at
 * the model's top supported level. Wired through the loop's existing
 * prepareNextTurn seam (loop.ts reads the snapshot's thinkingLevel); the loop
 * itself is unchanged, and the escalator is constructed only when the auto
 * flag is active, so flag-off runs behave byte-identically.
 *
 * The tier is tracked explicitly. It is read once, from the first level seen,
 * through the model's tierMap (`tierForPiLevel`): GLM-5.3 runs tier medium at
 * pi "high", so reading the tier off the level name alone would call it the
 * top tier and block escalation.
 */

import { tierForPiLevel, type ThinkingCapability } from "./capability.js";
import {
  nextTierUp,
  PI_LEVEL_ORDER,
  type PiModelThinkingLevel,
  type ThinkingTier,
} from "./tiers.js";

export interface ThinkingEscalationDecision {
  /** The pi thinking level for the next step. */
  level: PiModelThinkingLevel;
  /** The tier stepped to (already the escalated tier). */
  tier: ThinkingTier;
  from: PiModelThinkingLevel;
  reason: string;
}

function ladderPosition(level: string): number {
  const index = (PI_LEVEL_ORDER as readonly string[]).indexOf(level);
  return index >= 0 ? index : -1;
}

export class ThinkingEscalator {
  private consecutiveFailures = 0;
  private escalationsUsed = 0;
  private currentTier: ThinkingTier | undefined;

  constructor(
    private readonly params: {
      capability: ThinkingCapability;
      threshold?: number;
      maxEscalations?: number;
      log?: (line: string) => void;
    },
  ) {}

  /**
   * Called on each turn_end: a step whose tool results all failed extends the
   * streak; any successful tool resets it (frustration = consecutive failing
   * steps).
   */
  observeToolResults(toolResults: ReadonlyArray<{ isError?: boolean } | undefined>): void {
    if (toolResults.length === 0) {
      return;
    }
    const allFailed = toolResults.every((result) => result?.isError === true);
    this.consecutiveFailures = allFailed ? this.consecutiveFailures + 1 : 0;
  }

  /**
   * The loop's prepareNextTurn snapshot: the escalated thinkingLevel when the
   * frustration threshold is met, else undefined (loop keeps its config).
   */
  nextTurnSnapshot(currentLevel: string): { thinkingLevel: string } | undefined {
    if (this.currentTier === undefined) {
      this.currentTier = tierForPiLevel(this.params.capability, currentLevel);
    }
    const threshold = this.params.threshold ?? 2;
    const maxEscalations = this.params.maxEscalations ?? 2;
    if (
      this.currentTier === undefined ||
      this.consecutiveFailures < threshold ||
      this.escalationsUsed >= maxEscalations ||
      this.currentTier === "high"
    ) {
      return undefined;
    }
    const nextTier = nextTierUp(this.currentTier);
    const capability = this.params.capability;
    const tierLevel = capability.tierMap?.[nextTier] ?? nextTier;
    const currentPos = ladderPosition(currentLevel);
    const supported =
      typeof tierLevel === "string" &&
      ladderPosition(tierLevel) > currentPos &&
      capability.supportedLevels.includes(tierLevel as PiModelThinkingLevel)
        ? tierLevel
        : // Snap: the cheapest supported level strictly above the current one
          // (supportedLevels is ladder-ascending). Nothing above → give up.
          capability.supportedLevels.find(
            (level) => level !== "off" && ladderPosition(level) > currentPos,
          );
    if (!supported || typeof supported !== "string") {
      return undefined;
    }
    const failuresAtEscalation = this.consecutiveFailures;
    this.escalationsUsed += 1;
    // A fresh streak is required for the next escalation, which keeps the
    // per-run count bounded even in long failure storms.
    this.consecutiveFailures = 0;
    this.currentTier = nextTier;
    const decision: ThinkingEscalationDecision = {
      level: supported as PiModelThinkingLevel,
      tier: nextTier,
      from: currentLevel as PiModelThinkingLevel,
      reason: `consecutive tool failures (${failuresAtEscalation}) ≥ threshold ${threshold}`,
    };
    this.params.log?.(
      `[thinking-auto] escalate ${decision.from} → ${decision.level} ` +
        `(tier=${decision.tier}, escalation ${this.escalationsUsed}/${maxEscalations})`,
    );
    return { thinkingLevel: decision.level };
  }

  /** Current streak/escalation counters, for logs and tests. */
  state(): { consecutiveFailures: number; escalationsUsed: number } {
    return { consecutiveFailures: this.consecutiveFailures, escalationsUsed: this.escalationsUsed };
  }
}

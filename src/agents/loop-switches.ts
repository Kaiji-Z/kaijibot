import {
  DEFAULT_CONTEXT_BUDGET_CAP_TOKENS,
  resolveDynamicContextBudget,
} from "../agent-engine/compaction-trigger.js";
import type { KaijiBotConfig } from "../config/config.js";

/**
 * The agent loop's switches (`agents.defaults.loop`).
 */
export const DEFAULT_STEP_BUDGET_SOFT = 100;
export const DEFAULT_STEP_BUDGET_HARD = 150;
export const DEFAULT_CONTEXT_BUDGET_TOKENS = DEFAULT_CONTEXT_BUDGET_CAP_TOKENS;

export interface LoopSwitches {
  /** What changes from turn to turn rides in the user message, not in the system prompt. */
  stableSystemPrompt: boolean;
  /**
   * Explicit compaction budget override in tokens. When unset (`undefined`),
   * `resolveEffectiveContextBudget` computes `min(floor(contextWindow * 0.8), 400_000)`.
   * Set to `0` in config to disable the budget completely (`contextBudgetDisabled: true`).
   */
  contextBudgetTokens: number | undefined;
  /** True when the user explicitly set `contextBudgetTokens: 0` to disable dynamic budgeting. */
  contextBudgetDisabled: boolean;
  /**
   * Adds the `checkpoint` tool, with which the agent saves its working state
   * into the session; a context compaction repeats it after the summary.
   */
  checkpointTool: boolean;
  /**
   * Per-turn step budget: `soft` injects a wrap-up reminder, `hard` stops the
   * loop and reports unfinished work. Unset: no step budget.
   */
  stepBudget: { soft: number; hard: number } | undefined;
  /**
   * Surface adapter-level tool failures with `isError: true` and a structured
   * four-field envelope (`operation`, `params`, `reason`, `nextStep`).
   */
  visibleToolErrors: boolean;
  /**
   * Wrap untrusted external data in explicit delimiters and instruct the model
   * to treat marked content as data, never instructions.
   */
  untrustedMarking: boolean;
  /** Spill large `web_fetch` pages to disk with a compact preview + file pointer. */
  webFetchExtract: boolean;
  /** Compact `web_search` results to `{ title, url, snippet }` (opt-in, default off). */
  webSearchCompact: boolean;
  /** Append batching/parallel-tool guidance for multi-step turns. */
  heavyTurnHints: boolean;
  /** Lower reasoning effort to `low` on routine tool-followup steps (opt-in, default off). */
  routineStepsLowEffort: boolean;
  /**
   * Never use a summary the model cut off at its output limit, or returned
   * without text: it is asked for again, and a compaction whose summary is cut
   * off again fails instead of replacing the history with a fragment.
   */
  summaryTruncationGuard: boolean;
}

export function resolveLoopSwitches(cfg: KaijiBotConfig | undefined): LoopSwitches {
  const loop = cfg?.agents?.defaults?.loop;
  let stepBudget: { soft: number; hard: number } | undefined;
  if (loop?.stepBudget !== undefined) {
    const soft = loop.stepBudget.soft ?? DEFAULT_STEP_BUDGET_SOFT;
    const hard = Math.max(soft, loop.stepBudget.hard ?? DEFAULT_STEP_BUDGET_HARD);
    stepBudget = { soft, hard };
  }
  const contextBudgetDisabled = loop?.contextBudgetTokens === 0;
  const contextBudgetTokens =
    !contextBudgetDisabled && typeof loop?.contextBudgetTokens === "number"
      ? loop.contextBudgetTokens
      : undefined;
  return {
    stableSystemPrompt: loop?.stableSystemPrompt !== false,
    contextBudgetTokens,
    contextBudgetDisabled,
    checkpointTool: loop?.checkpointTool !== false,
    stepBudget,
    visibleToolErrors: loop?.visibleToolErrors !== false,
    untrustedMarking: loop?.untrustedMarking !== false,
    webFetchExtract: loop?.webFetchExtract !== false,
    webSearchCompact: loop?.webSearchCompact === true,
    heavyTurnHints: loop?.heavyTurnHints !== false,
    routineStepsLowEffort: loop?.routineStepsLowEffort === true,
    summaryTruncationGuard: loop?.summaryTruncationGuard !== false,
  };
}

/**
 * Resolve the effective compaction budget for a given model context window:
 * - explicit `0` → `undefined` (disabled, model window decides)
 * - explicit positive number → that override
 * - unset → dynamic dual-track `min(floor(contextWindow * 0.8), 400_000)`
 */
export function resolveEffectiveContextBudget(
  switches: Pick<LoopSwitches, "contextBudgetTokens" | "contextBudgetDisabled">,
  contextWindow: number,
): number | undefined {
  if (switches.contextBudgetDisabled) {
    return undefined;
  }
  if (switches.contextBudgetTokens !== undefined && switches.contextBudgetTokens > 0) {
    return switches.contextBudgetTokens;
  }
  return resolveDynamicContextBudget(contextWindow);
}

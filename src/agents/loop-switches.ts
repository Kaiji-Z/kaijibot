import type { KaijiBotConfig } from "../config/config.js";

/**
 * The agent loop's switches (`agents.defaults.loop`). Every one is off unless it
 * is set: off, the loop behaves as it did before the switch existed, so a run
 * with the switches on compares with one without them.
 */
export const DEFAULT_STEP_BUDGET_SOFT = 100;
export const DEFAULT_STEP_BUDGET_HARD = 150;
export const DEFAULT_CONTEXT_BUDGET_TOKENS = 80_000;

export interface LoopSwitches {
  /** What changes from turn to turn rides in the user message, not in the system prompt. */
  stableSystemPrompt: boolean;
  /**
   * A context larger than this many tokens — all of it: system prompt, tools
   * and history — is compacted when its turn ends, whatever the model's window;
   * and the engine's own compactions then announce themselves to the hooks.
   * Defaults to 80_000; set to 0 to disable.
   */
  contextBudgetTokens: number | undefined;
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
}

export function resolveLoopSwitches(cfg: KaijiBotConfig | undefined): LoopSwitches {
  const loop = cfg?.agents?.defaults?.loop;
  let stepBudget: { soft: number; hard: number } | undefined;
  if (loop?.stepBudget !== undefined) {
    const soft = loop.stepBudget.soft ?? DEFAULT_STEP_BUDGET_SOFT;
    const hard = Math.max(soft, loop.stepBudget.hard ?? DEFAULT_STEP_BUDGET_HARD);
    stepBudget = { soft, hard };
  }
  const contextBudgetTokens =
    loop?.contextBudgetTokens === 0
      ? undefined
      : (loop?.contextBudgetTokens ?? DEFAULT_CONTEXT_BUDGET_TOKENS);
  return {
    stableSystemPrompt: loop?.stableSystemPrompt !== false,
    contextBudgetTokens,
    checkpointTool: loop?.checkpointTool !== false,
    stepBudget,
    visibleToolErrors: loop?.visibleToolErrors !== false,
    untrustedMarking: loop?.untrustedMarking !== false,
    webFetchExtract: loop?.webFetchExtract !== false,
    webSearchCompact: loop?.webSearchCompact === true,
    heavyTurnHints: loop?.heavyTurnHints !== false,
    routineStepsLowEffort: loop?.routineStepsLowEffort === true,
  };
}

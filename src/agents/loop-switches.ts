import type { KaijiBotConfig } from "../config/config.js";

/**
 * The agent loop's switches (`agents.defaults.loop`). Every one is off unless it
 * is set: off, the loop behaves as it did before the switch existed, so a run
 * with the switches on compares with one without them.
 */
export interface LoopSwitches {
  /** What changes from turn to turn rides in the user message, not in the system prompt. */
  stableSystemPrompt: boolean;
  /**
   * A context larger than this many tokens — all of it: system prompt, tools
   * and history — is compacted when its turn ends, whatever the model's window;
   * and the engine's own compactions then announce themselves to the hooks.
   * Unset: only the model's window decides.
   */
  contextBudgetTokens: number | undefined;
  /**
   * Adds the `checkpoint` tool, with which the agent saves its working state
   * into the session; a context compaction repeats it after the summary.
   */
  checkpointTool: boolean;
}

export function resolveLoopSwitches(cfg: KaijiBotConfig | undefined): LoopSwitches {
  const loop = cfg?.agents?.defaults?.loop;
  return {
    stableSystemPrompt: loop?.stableSystemPrompt === true,
    contextBudgetTokens: loop?.contextBudgetTokens,
    checkpointTool: loop?.checkpointTool === true,
  };
}

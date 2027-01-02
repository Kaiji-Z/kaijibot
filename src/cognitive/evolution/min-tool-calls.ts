import type { KaijiBotConfig } from "../../config/types.kaijibot.js";

/**
 * The machine gate of skill evolution: how many tool calls a turn needs before it raises an
 * evolution signal. A leaf module — the hard trigger, the after-turn entry and the embedded
 * runner's own look all read it, and none of them should pull the rest of the cognitive layer
 * in for one number.
 *
 * Three until 2027-01-02: a vendor's agent raised the signal on nearly every substantive answer
 * (its own file reads and web searches count), and KaijiBot's on most. The operator moved it to
 * six and made it a config key (`cognitive.evolution.minToolCalls`). The count is a noise
 * filter, not a judgment of worth — the Agent makes that in the heartbeat that follows.
 */
export const DEFAULT_EVOLUTION_MIN_TOOL_CALLS = 6;

const MAX_EVOLUTION_MIN_TOOL_CALLS = 100;

/** The configured threshold, or the default when it is absent or not a usable integer. */
export function resolveEvolutionMinToolCalls(config?: KaijiBotConfig): number {
  const configured = config?.cognitive?.evolution?.minToolCalls;
  if (typeof configured === "number" && Number.isInteger(configured) && configured >= 1) {
    return Math.min(configured, MAX_EVOLUTION_MIN_TOOL_CALLS);
  }
  return DEFAULT_EVOLUTION_MIN_TOOL_CALLS;
}

/** Whether a turn made enough tool calls to raise a signal, by the configured threshold. */
export function reachesEvolutionSignalThreshold(
  toolCount: number,
  config?: KaijiBotConfig,
): boolean {
  return toolCount >= resolveEvolutionMinToolCalls(config);
}

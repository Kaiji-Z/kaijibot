import type { ThinkingLevel } from "@earendil-works/pi-ai/compat";
import type { StreamFn } from "../../../agent-engine/types.js";

/**
 * Reports the reasoning level each model call asks for.
 *
 * The level is not fixed for a run: in-run escalation (ThinkingEscalator)
 * raises it after consecutive failing tool steps and `routineStepsLowEffort`
 * lowers it on follow-up steps, both inside the loop. The latest report is
 * therefore the level the run's final answer was produced at — which the
 * level the run started with is not.
 *
 * An observer only: the call goes on unchanged.
 */
export function wrapStreamFnObserveThinkingLevel(
  baseFn: StreamFn,
  onReasoning: (level: ThinkingLevel | undefined) => void,
): StreamFn {
  return (model, context, options) => {
    onReasoning(options?.reasoning);
    return baseFn(model, context, options);
  };
}

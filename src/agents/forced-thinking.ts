import type {
  Api,
  Model,
  OpenAICompletionsCompat,
  ThinkingLevel,
} from "@earendil-works/pi-ai/compat";
import type { StreamFn } from "../agent-engine/types.js";
import { detectOpenAICompletionsCompat } from "./openai-completions-compat.js";

/**
 * Models that always think, the GLM-5.3 family: the API rejects a request that
 * asks to switch thinking off (HTTP 400, code 1210) and takes an effort — low,
 * high or max — instead. A model entry declares this through pi-ai's
 * `thinkingLevelMap`: a string under `off` names the effort to send when a call
 * asks for thinking off. The zai provider declares it on its manifest entries.
 *
 * pi-ai's zai format answers a call without a reasoning option with
 * `thinking: { type: "disabled" }`, so such a request is clamped: thinking stays
 * on, at that effort. pi-ai leaves the effort out of a zai-format request, hence
 * the write to the body here.
 */

/** The effort a model that always thinks runs at when asked for thinking off. */
export function resolveForcedThinkingOffEffort(model: Model<Api>): string | undefined {
  if (typeof model.thinkingLevelMap?.off !== "string" || model.api !== "openai-completions") {
    return undefined;
  }
  // Model["compat"] is a union across APIs; the model is a completions one here.
  const compat = model.compat as OpenAICompletionsCompat | undefined;
  const thinkingFormat =
    compat?.thinkingFormat ??
    (model.provider === "zai"
      ? "zai"
      : detectOpenAICompletionsCompat(model).defaults.thinkingFormat);
  return thinkingFormat === "zai" ? model.thinkingLevelMap.off : undefined;
}

/** Whether a request's reasoning option asks for thinking off (no option does). */
export function isThinkingOff(reasoning: ThinkingLevel | "off" | undefined): boolean {
  return reasoning === undefined || reasoning === "off";
}

/** Clamps a request body in place: thinking on, at the model's lowest effort. */
export function clampForcedThinkingPayload(
  model: Model<Api>,
  payload: Record<string, unknown>,
): void {
  const effort = resolveForcedThinkingOffEffort(model);
  if (effort === undefined) {
    return;
  }
  payload.thinking = { type: "enabled" };
  payload.reasoning_effort = effort;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

/**
 * The stream function with the clamp on every request that asks for thinking
 * off on a model that cannot. The clamp is the last write to the body: it runs
 * once the caller's `onPayload` hook settled the payload pi-ai sends, so that a
 * provider's own wrapper — which asks for the effort and leaves `thinking` out
 * — cannot be undone, and neither can this.
 *
 * The API's default for a request without `thinking` is "on", but that is not
 * something to rely on: on 2026-12-02 the same endpoint answered
 * `thinking: { type: "disabled" }` with 200 for five probes and with 400 for the
 * eleven that followed within the hour.
 */
export function wrapStreamFnForcedThinking(base: StreamFn): StreamFn {
  return (model, context, options) => {
    if (!isThinkingOff(options?.reasoning) || resolveForcedThinkingOffEffort(model) === undefined) {
      return base(model, context, options);
    }
    const onPayload = options?.onPayload;
    const clamp = (settled: unknown): unknown => {
      if (settled && typeof settled === "object") {
        clampForcedThinkingPayload(model, settled as Record<string, unknown>);
      }
      return settled;
    };
    return base(model, context, {
      ...options,
      onPayload: (payload, payloadModel) => {
        const settled = onPayload?.(payload, payloadModel);
        if (isPromiseLike(settled)) {
          return settled.then(clamp);
        }
        // No replacement: the payload pi-ai holds is the one to clamp
        return clamp(settled === undefined ? payload : settled);
      },
    });
  };
}

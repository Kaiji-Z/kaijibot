/**
 * Model transport: the seam between the loop and a model backend.
 *
 * The loop knows three things about a model — ask it for a stream of assistant
 * events, iterate them, read the final message — and nothing else.
 * `ModelTransport` is exactly that. `piAiModelTransport` adapts
 * `@earendil-works/pi-ai`'s `streamSimple`, which is the default; the runner's
 * stream wrappers are plain `StreamFn` functions the agent takes as-is.
 *
 * (Not to be confused with pi-ai's `Transport`, a string that tells a stream
 * function which wire protocol to prefer.)
 *
 * Contract of every model transport (inherited from pi-ai's stream function):
 * never throw or reject for request, model or runtime failures; encode them in
 * the stream as a final assistant message with stopReason "error" or "aborted"
 * and an `errorMessage`.
 */

import { createAssistantMessageEventStream, streamSimple } from "@earendil-works/pi-ai/compat";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
  Usage,
} from "@earendil-works/pi-ai/compat";
import type { ModelStream, StreamFn } from "./types.js";

/** How the loop reaches a model. */
export interface ModelTransport {
  stream(
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ): ModelStream | Promise<ModelStream>;
}

/** `streamSimple` as a stream function: the default way the loop reaches a model. */
export const piAiStreamFn: StreamFn = (model, context, options) =>
  streamSimple(model, context, options);

/** The pi-ai adapter. */
export const piAiModelTransport: ModelTransport = {
  stream: piAiStreamFn,
};

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function createTransportFailureMessage(model: Model<Api>, error: unknown): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: ZERO_USAGE,
    stopReason: "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  };
}

function pushTransportFailure(
  target: AssistantMessageEventStream,
  model: Model<Api>,
  error: unknown,
): void {
  const failure = createTransportFailureMessage(model, error);
  target.push({ type: "error", reason: "error", error: failure });
}

/**
 * Forward a model transport into a pi-ai event stream. The loop reads events
 * as they arrive; a transport that throws (breaking its contract) still ends
 * up as an error assistant message in the stream.
 */
async function pipeModelStream(
  transport: ModelTransport,
  target: AssistantMessageEventStream,
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
): Promise<void> {
  let source: ModelStream;
  try {
    source = await transport.stream(model, context, options);
  } catch (error) {
    pushTransportFailure(target, model, error);
    return;
  }
  try {
    for await (const event of source) {
      target.push(event);
      if (event.type === "done" || event.type === "error") {
        return;
      }
    }
    // The source ended without a terminal event; its final message is whatever it resolved to.
    target.end(await source.result());
  } catch (error) {
    pushTransportFailure(target, model, error);
  }
}

/** Use a model transport where a `StreamFn` (pi's stream class) is required. */
export function modelTransportAsStreamFn(transport: ModelTransport): StreamFn {
  return async (model, context, options) => {
    const target = createAssistantMessageEventStream();
    void pipeModelStream(transport, target, model, context, options);
    return target;
  };
}

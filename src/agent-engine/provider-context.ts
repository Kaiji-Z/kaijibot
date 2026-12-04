/**
 * The context a registered transport or provider plugin receives.
 *
 * pi-ai 1.7 folds `Context.systemPrompt` and `Context.tools` into a leading
 * system message (`normalizeContext`) before it dispatches a request, so a
 * registered `stream` / `streamSimple` is called with a `TranscriptContext`.
 * Every transport here reads the two fields off the context directly, and a
 * `TranscriptContext` still satisfies `Context` because both fields are
 * optional: nothing fails to compile, and the request goes out without its
 * system prompt and tools. Unfolding at the registration boundary is the exact
 * inverse of the fold, so transports keep the shape they were written for.
 *
 * Later system messages (instruction deltas, named prompt sections, tool
 * changes mid-conversation) have no counterpart in `Context` and are not
 * projected; nothing in this repo produces them.
 */
import {
  getCurrentTools,
  getInitialSystemMessage,
  withoutInitialSystemMessage,
  type Context,
  type TranscriptContext,
} from "@earendil-works/pi-ai/compat";

export function toProviderContext(context: TranscriptContext): Context {
  const initial = getInitialSystemMessage(context.messages);
  // Not the fold's leading message (rich content): leave the transcript as is.
  if (!initial || typeof initial.content !== "string") {
    return { messages: context.messages };
  }
  const tools = getCurrentTools(context.messages);
  return {
    // The fold writes "" when there were tools but no prompt; `Context` omits it.
    ...(initial.content.length > 0 ? { systemPrompt: initial.content } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    messages: withoutInitialSystemMessage(context.messages),
  };
}

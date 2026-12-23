import { isTruthyEnvValue } from "../../infra/env.js";
import { isInternalMessageChannel } from "../../utils/message-channel.js";
import type { TemplateContext } from "../templating.js";
import type { ReasoningLevel } from "../thinking.js";
import type { InlineDirectives } from "./directive-handling.js";

/**
 * `KAIJIBOT_CONTROL_UI_REASONING_LEGACY=1`: a Control UI session goes back to the model default
 * for reasoning, so its page gets no live thinking stream (rollback of gateway follow-up #4).
 */
function controlUiReasoningStreamDisabled(): boolean {
  return isTruthyEnvValue(process.env.KAIJIBOT_CONTROL_UI_REASONING_LEGACY);
}

/**
 * The reasoning level for a session where neither a directive, the session nor the agent set
 * one; `null` leaves it to the model default.
 *
 * A Control UI session streams its reasoning: the page shows the thinking while the turn runs
 * instead of only after it. A chat channel is left alone.
 */
export function resolveUnsetReasoningLevel(params: {
  sessionCtx: Pick<TemplateContext, "Surface" | "Provider">;
}): ReasoningLevel | null {
  if (controlUiReasoningStreamDisabled()) {
    return null;
  }
  const channel = params.sessionCtx.Surface ?? params.sessionCtx.Provider;
  return isInternalMessageChannel(channel) ? "stream" : null;
}

const CLEARED_EXEC_FIELDS = {
  hasExecDirective: false,
  execHost: undefined,
  execSecurity: undefined,
  execAsk: undefined,
  execNode: undefined,
  rawExecHost: undefined,
  rawExecSecurity: undefined,
  rawExecAsk: undefined,
  rawExecNode: undefined,
  hasExecOptions: false,
  invalidExecHost: false,
  invalidExecSecurity: false,
  invalidExecAsk: false,
  invalidExecNode: false,
} satisfies Partial<InlineDirectives>;

export function clearInlineDirectives(cleaned: string): InlineDirectives {
  return {
    cleaned,
    hasThinkDirective: false,
    thinkLevel: undefined,
    rawThinkLevel: undefined,
    hasVerboseDirective: false,
    verboseLevel: undefined,
    rawVerboseLevel: undefined,
    hasFastDirective: false,
    fastMode: undefined,
    rawFastMode: undefined,
    hasReasoningDirective: false,
    reasoningLevel: undefined,
    rawReasoningLevel: undefined,
    hasElevatedDirective: false,
    elevatedLevel: undefined,
    rawElevatedLevel: undefined,
    ...CLEARED_EXEC_FIELDS,
    hasStatusDirective: false,
    hasModelDirective: false,
    rawModelDirective: undefined,
    hasQueueDirective: false,
    queueMode: undefined,
    queueReset: false,
    rawQueueMode: undefined,
    debounceMs: undefined,
    cap: undefined,
    dropPolicy: undefined,
    rawDebounce: undefined,
    rawCap: undefined,
    rawDrop: undefined,
    hasQueueOptions: false,
  };
}

export function clearExecInlineDirectives(directives: InlineDirectives): InlineDirectives {
  return {
    ...directives,
    ...CLEARED_EXEC_FIELDS,
  };
}

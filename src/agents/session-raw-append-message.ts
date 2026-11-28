import type { SessionStore } from "../agent-engine/types.js";

const RAW_APPEND_MESSAGE = Symbol("kaijibot.session.rawAppendMessage");

export type SessionManagerWithRawAppend = SessionStore & {
  [RAW_APPEND_MESSAGE]?: SessionStore["appendMessage"];
};

/**
 * Return the unguarded appendMessage implementation for a session manager.
 */
export function getRawSessionAppendMessage(
  sessionManager: SessionStore,
): SessionStore["appendMessage"] {
  const rawAppend = (sessionManager as SessionManagerWithRawAppend)[RAW_APPEND_MESSAGE];
  return rawAppend ?? sessionManager.appendMessage.bind(sessionManager);
}

export function setRawSessionAppendMessage(
  sessionManager: SessionStore,
  appendMessage: SessionStore["appendMessage"],
): void {
  (sessionManager as SessionManagerWithRawAppend)[RAW_APPEND_MESSAGE] = appendMessage;
}

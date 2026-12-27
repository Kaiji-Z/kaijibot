import type { GatewayRequest } from "./agents.ts";

// The chat-side RPC wrappers the UI calls (live capture 2026-12-19; params from
// src/gateway/protocol/schema/logs-chat.ts). Note: the OLD UI calls chat.history with
// `{sessionKey, limit: 200}` and no maxChars (ui/src/ui/controllers/chat.ts:102); maxChars
// exists in the schema (1..500_000) and the new UI pages with limit: 50 + maxChars.

/** One message row of `chat.history` / `session.message` (the fields the UI reads). */
export type ChatMessageRow = {
  role?: string;
  content?: unknown;
  timestamp?: number;
  provider?: string;
  model?: string;
  /** The model the provider actually answered with, when it differs from `model`. */
  responseModel?: string;
  /** The thinking level the reply's last model call ran at (stamped at persistence). */
  thinkingLevel?: string;
  messageId?: string;
  messageSeq?: number;
  /** The run that wrote the row (live `session.message` mirrors only; `chat.history` rows and
   *  rows of an older gateway have none): the id the `chat` frames of that run carry. */
  runId?: string;
  /** `toolUse` while the turn goes on (a tool call follows it); `stop` on the reply. */
  stopReason?: string;
  /** How long that model call took (assistant rows; live capture 2026-12-21). */
  durationMs?: number;
  /** Why a call ended in `error` — the provider's own words (recorded 2026-12-22: `429: {…}`). */
  errorMessage?: string;
  /** Provider-reported usage of that model call (assistant rows; pi-ai shape). */
  usage?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    totalTokens?: number;
    cost?: { input?: number; output?: number; total?: number };
  };
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
};

/** `chat.history {sessionKey, limit, maxChars}` — the messages of one session, oldest first. */
export async function fetchChatHistory(
  request: GatewayRequest,
  params: { sessionKey: string; limit: number; maxChars: number },
): Promise<ChatMessageRow[]> {
  const payload = await request<{ messages?: unknown }>("chat.history", params);
  const messages = (payload ?? {}).messages;
  return Array.isArray(messages) ? (messages as ChatMessageRow[]) : [];
}

/** `chat.abort {sessionKey, runId?}` — stops the run in that session. */
export function abortChat(
  request: GatewayRequest,
  params: { sessionKey: string; runId?: string },
): Promise<unknown> {
  return request("chat.abort", params);
}

/** `chat.snapshot {sessionKey, runId?}` — the words a session's running reply has shown so far
 *  (asked when a streamed frame was dropped); `runId` is null when no run is on the session. */
export async function fetchChatSnapshot(
  request: GatewayRequest,
  params: { sessionKey: string; runId?: string },
): Promise<{ runId: string | null; text: string }> {
  return request("chat.snapshot", params);
}

/** `chat.send {sessionKey, message, idempotencyKey}` — starts one run (runId = the key). */
export function sendChat(
  request: GatewayRequest,
  params: { sessionKey: string; message: string; idempotencyKey: string },
): Promise<unknown> {
  return request("chat.send", params);
}

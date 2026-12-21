import { create, type StoreApi, type UseBoundStore } from "zustand";
import {
  buildTimeline,
  mergeMessageRow,
  textOfContent,
  type TimelineEntry,
} from "../domain/timeline.ts";
import type { FinalMessage } from "../domain/types.ts";
import {
  asObject,
  type ChatEventPayload,
  type GatewayFrame,
  type SessionMessagePayload,
} from "../gateway/frames.ts";
import type { ChatMessageRow } from "../rpc/chat.ts";

// One bot page's conversation state (spec 5.6): the loaded history rows, the live streaming
// text, and the timeline derived from them. The chat events here are the page's own session's;
// frames for other sessions are ignored (the store carries one session at a time).

export type ChatState = {
  sessionKey: string | null;
  /** The history rows as `chat.history` returned them (plus live `session.message` merges). */
  rows: ChatMessageRow[];
  finals: Record<string, FinalMessage>;
  streaming: { runId: string | null; text: string };
  loading: boolean;
  hasMore: boolean;
  oldestAt: number | null;
  /** A successful `sessions.reset {reason:"new"}` put a 「新话题」 divider at the top. */
  topicDivided: boolean;
};

export const EMPTY_CHAT_STATE: ChatState = {
  sessionKey: null,
  rows: [],
  finals: {},
  streaming: { runId: null, text: "" },
  loading: false,
  hasMore: false,
  oldestAt: null,
  topicDivided: false,
};

function chatTextOf(payload: ChatEventPayload): string {
  return textOfContent(payload.message?.content);
}

/** Finals only matter until their mirror lands; a long-lived page keeps the most recent ones. */
const MAX_FINALS = 100;

function pruneFinals(finals: Record<string, FinalMessage>): Record<string, FinalMessage> {
  const keys = Object.keys(finals);
  if (keys.length < MAX_FINALS) {
    return finals;
  }
  const kept: Record<string, FinalMessage> = {};
  for (const key of keys.slice(keys.length - MAX_FINALS / 2)) {
    const final = finals[key];
    if (final) {
      kept[key] = final;
    }
  }
  return kept;
}

/** Pure reducers (exported for the fixture replays of the tests). */

export function applyChatHistory(
  state: ChatState,
  sessionKey: string,
  rows: ChatMessageRow[],
): ChatState {
  const oldest = rows.length > 0 ? (rows[0]?.timestamp ?? null) : null;
  return {
    ...state,
    sessionKey,
    rows,
    loading: false,
    hasMore: rows.length >= 50,
    oldestAt: oldest,
    topicDivided: false,
  };
}

export function applyChatFrame(state: ChatState, frame: GatewayFrame): ChatState {
  if (frame.event !== "chat" || !state.sessionKey) {
    return state;
  }
  const payload = asObject(frame.payload) as ChatEventPayload;
  if (payload.sessionKey !== state.sessionKey) {
    return state;
  }
  if (payload.state === "delta") {
    // §5.11 performance rule: the assistant text streams into the Timeline's local buffer (it
    // subscribes to the bus), never per-delta through this store. The store keeps only the
    // run marker so the page knows a stream is active.
    const runId = payload.runId ?? null;
    if (runId && state.streaming.runId !== runId) {
      return { ...state, streaming: { runId, text: "" } };
    }
    return state;
  }
  if (payload.state === "final") {
    const text = chatTextOf(payload);
    let finals = state.finals;
    if (payload.runId && payload.message) {
      // Keyed by RUN: a run's block carries its own final, and only until the persisted mirror
      // of that message renders (buildTimeline). Keyed by session every block of the session
      // showed the latest reply — the operator saw one answer twice.
      finals = {
        ...pruneFinals(state.finals),
        [payload.runId]: {
          sessionKey: state.sessionKey,
          runId: payload.runId,
          text,
          at: payload.message.timestamp ?? Date.now(),
          failed: false,
        },
      };
    }
    // The final's row also lands through `session.message`; clear the stream at once.
    return { ...state, streaming: { runId: null, text: "" }, finals };
  }
  if (payload.state === "error" || payload.state === "aborted") {
    return { ...state, streaming: { runId: null, text: "" } };
  }
  return state;
}

export function applySessionMessage(state: ChatState, payload: SessionMessagePayload): ChatState {
  if (!state.sessionKey || payload.sessionKey !== state.sessionKey) {
    return state;
  }
  const message = asObject(payload.message) as ChatMessageRow | null;
  if (!message || (message.role !== "user" && message.role !== "assistant")) {
    return state;
  }
  const row: ChatMessageRow = { ...message, messageId: payload.messageId ?? message.messageId };
  return { ...state, rows: mergeMessageRow(state.rows, row) };
}

export function createChatStore(): UseBoundStore<StoreApi<ChatState>> {
  return create<ChatState>()(() => EMPTY_CHAT_STATE);
}

export function timelineOf(
  state: ChatState,
  runs: import("../domain/types.ts").RunView[] = [],
): TimelineEntry[] {
  return buildTimeline({ rows: state.rows, runs, finals: state.finals });
}

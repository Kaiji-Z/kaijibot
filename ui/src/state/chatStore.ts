import { create, type StoreApi, type UseBoundStore } from "zustand";
import {
  mergeMessageRow,
  normalizeForCompare,
  shownUserTurn,
  textOfContent,
  type TimelineEntry,
} from "../domain/timeline.ts";
import type { FinalMessage, PendingTurn, RunView } from "../domain/types.ts";
import { buildWorkTimeline } from "../domain/work-block.ts";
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

/** The rows of a turn's work (spec §14.5): what the user and the bot said, and what tools returned. */
const CONVERSATION_ROLES: ReadonlySet<string> = new Set(["user", "assistant", "toolResult"]);

export type ChatState = {
  sessionKey: string | null;
  /** The history rows as `chat.history` returned them (plus live `session.message` merges). */
  rows: ChatMessageRow[];
  finals: Record<string, FinalMessage>;
  streaming: { runId: string | null; text: string };
  /** The message the user just sent, on screen before the gateway echoes it (spec §14.5). */
  pendingTurn: PendingTurn | null;
  loading: boolean;
  hasMore: boolean;
  oldestAt: number | null;
  /** A successful `sessions.reset {reason:"new"}` put a 「新话题」 divider at the top. */
  topicDivided: boolean;
  /** The latest rows of the conversations left open recently, by session key (spec §14.4):
   *  going back to one shows them at once, and the pull that follows replaces them. */
  kept: Record<string, ChatMessageRow[]>;
  /** The keys of `kept`, least recently kept first; the first leave past the cap. */
  keptOrder: string[];
  /** Bumped by something outside the page that changed the open conversation on the gateway
   *  (the info rail's 「清空上下文」): the page pulls the history again when it changes. */
  reloadAsk: number;
};

export const EMPTY_CHAT_STATE: ChatState = {
  sessionKey: null,
  rows: [],
  finals: {},
  streaming: { runId: null, text: "" },
  pendingTurn: null,
  loading: false,
  hasMore: false,
  oldestAt: null,
  topicDivided: false,
  kept: {},
  keptOrder: [],
  reloadAsk: 0,
};

/** A successful `sessions.reset {reason:"new"}`: the rows go and a 「新话题」 divider stands at
 *  the top of the conversation until the next pull or session change. The finals go with the
 *  rows (2026-12-27): a reply a final stands in for has no row once the rows are cleared, and it
 *  came back under the divider — `/new` looked stuck on the answer from before it. The runs of
 *  the session are forgotten beside this (state/new-topic.ts). */
export function startNewTopic(state: ChatState): ChatState {
  return { ...state, rows: [], finals: {}, pendingTurn: null, topicDivided: true };
}

/** The open conversation changed elsewhere; the page pulls its history again. */
export function requestHistoryReload(state: ChatState): ChatState {
  return { ...state, reloadAsk: state.reloadAsk + 1 };
}

/** Conversations whose rows are remembered at once. */
export const MAX_KEPT_HISTORIES = 8;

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

/** The run a just-sent message started is over: the optimistic block goes with it. */
function settlePending(pending: PendingTurn | null, runId: string | undefined): PendingTurn | null {
  if (!pending) {
    return null;
  }
  // A steer or a queued message has no run id of its own: the turn's end is its end.
  return pending.runId === null || pending.runId === runId ? null : pending;
}

/** Pure reducers (exported for the fixture replays of the tests). */

/** Pure: `rows` are what `sessionKey` last showed; a conversation showing nothing is forgotten. */
export function keepHistory(
  state: ChatState,
  sessionKey: string,
  rows: ChatMessageRow[],
): ChatState {
  if (rows.length === 0) {
    if (!(sessionKey in state.kept)) {
      return state;
    }
    const kept = { ...state.kept };
    delete kept[sessionKey];
    return {
      ...state,
      kept,
      keptOrder: state.keptOrder.filter((key) => key !== sessionKey),
    };
  }
  const order = [...state.keptOrder.filter((key) => key !== sessionKey), sessionKey];
  const kept: Record<string, ChatMessageRow[]> = { ...state.kept, [sessionKey]: rows };
  while (order.length > MAX_KEPT_HISTORIES) {
    const oldest = order.shift();
    if (oldest === undefined) {
      break;
    }
    delete kept[oldest];
  }
  return { ...state, kept, keptOrder: order };
}

export function applyChatHistory(
  state: ChatState,
  sessionKey: string,
  rows: ChatMessageRow[],
  limit = 50,
): ChatState {
  const oldest = rows.length > 0 ? (rows[0]?.timestamp ?? null) : null;
  return keepHistory(
    {
      ...state,
      sessionKey,
      rows,
      loading: false,
      hasMore: rows.length >= limit,
      oldestAt: oldest,
      topicDivided: false,
      // The pull is what the gateway has; a send still in flight is not its business.
      pendingTurn: null,
    },
    sessionKey,
    rows,
  );
}

/**
 * The page opened `sessionKey` (spec §14.4). What that conversation last showed is on screen at
 * once — the store's own rows when it is the same one, else its kept copy — and the pull the
 * page makes over it is what the gateway has now.
 */
export function openChatSession(state: ChatState, sessionKey: string): ChatState {
  const sameSession = state.sessionKey === sessionKey;
  // The conversation left behind is remembered as it stood, with everything that landed since.
  const remembered =
    sameSession || state.sessionKey === null
      ? state
      : keepHistory(state, state.sessionKey, state.rows);
  const rows = sameSession ? state.rows : (remembered.kept[sessionKey] ?? []);
  return {
    ...remembered,
    sessionKey,
    rows,
    loading: true,
    hasMore: rows.length >= 50,
    oldestAt: rows.length > 0 ? (rows[0]?.timestamp ?? null) : null,
    streaming: { runId: null, text: "" },
    pendingTurn: null,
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
    return {
      ...state,
      streaming: { runId: null, text: "" },
      finals,
      pendingTurn: settlePending(state.pendingTurn, payload.runId),
    };
  }
  if (payload.state === "error" || payload.state === "aborted") {
    // A stopped run keeps the words it had written: the abort frame carries the partial text, and
    // it is the run's reply — on the run's block — until the row the gateway persists of the
    // partial takes over. (2026-12-27: the stream buffer went with the frame and nothing stood in
    // for the text, so the half-written reply was off the page until its row came, for good when
    // no row came.)
    const partial = payload.state === "aborted" ? chatTextOf(payload) : "";
    const finals =
      payload.runId && partial
        ? {
            ...pruneFinals(state.finals),
            [payload.runId]: {
              sessionKey: state.sessionKey,
              runId: payload.runId,
              text: partial,
              at: payload.message?.timestamp ?? Date.now(),
              failed: false,
            },
          }
        : state.finals;
    return {
      ...state,
      streaming: { runId: null, text: "" },
      finals,
      pendingTurn: settlePending(state.pendingTurn, payload.runId),
    };
  }
  return state;
}

export function applySessionMessage(state: ChatState, payload: SessionMessagePayload): ChatState {
  if (!state.sessionKey || payload.sessionKey !== state.sessionKey) {
    return state;
  }
  const message = asObject(payload.message) as ChatMessageRow | null;
  // A tool's result row is kept too: a turn's block is read off the rows, and the text a tool
  // returned exists nowhere else (live capture 2026-12-21: the tool result event carries none).
  if (!message || !CONVERSATION_ROLES.has(message.role ?? "")) {
    return state;
  }
  let { pendingTurn } = state;
  if (message.role === "user" && pendingTurn && !pendingTurn.echoed) {
    // The gateway's own row of the message just sent: the same words, arriving right after the
    // send — by arrival, not by clock (a phone's clock is not the gateway's, and the same words
    // may have been sent a minute ago). The optimistic bubble steps aside for it instead of
    // showing the message twice. The words are read off the row as the conversation shows
    // them — behind any queued events that stand in front of the stored turn. A row that is
    // an internal run (nothing shown) is never the echo.
    const shown = shownUserTurn(textOfContent(message.content));
    if (shown && normalizeForCompare(shown) === normalizeForCompare(pendingTurn.text)) {
      pendingTurn = { ...pendingTurn, echoed: true };
    }
  }
  // The run that wrote the row rides along: the timeline pairs a run's final with the row that
  // names it instead of comparing words (a mangled final stood beside its own row).
  const row: ChatMessageRow = {
    ...message,
    messageId: payload.messageId ?? message.messageId,
    ...(payload.runId ? { runId: payload.runId } : {}),
  };
  return { ...state, rows: mergeMessageRow(state.rows, row), pendingTurn };
}

/** The user pressed send: the message is on screen from here, before any answer. */
export function applySending(state: ChatState, turn: PendingTurn): ChatState {
  return { ...state, pendingTurn: turn };
}

/** The gateway took the message and started a run for it. */
export function applySent(state: ChatState, localId: string, runId: string | null): ChatState {
  if (!state.pendingTurn || state.pendingTurn.localId !== localId) {
    return state;
  }
  return { ...state, pendingTurn: { ...state.pendingTurn, runId } };
}

/** The send itself failed: the message was never the gateway's, so it is not a turn. */
export function applySendFailed(state: ChatState, localId: string): ChatState {
  if (!state.pendingTurn || state.pendingTurn.localId !== localId) {
    return state;
  }
  return { ...state, pendingTurn: null };
}

export function createChatStore(): UseBoundStore<StoreApi<ChatState>> {
  return create<ChatState>()(() => EMPTY_CHAT_STATE);
}

export function timelineOf(
  state: ChatState,
  runs: RunView[] = [],
  extra: { sessionRunning?: boolean; replyMeta?: boolean; contextTokens?: number } = {},
): TimelineEntry[] {
  return buildWorkTimeline({
    rows: state.rows,
    runs,
    finals: state.finals,
    sessionKey: state.sessionKey,
    sessionRunning: extra.sessionRunning,
    pendingTurn: state.pendingTurn,
    replyMeta: extra.replyMeta,
    contextTokens: extra.contextTokens,
  });
}

import { create, type StoreApi, type UseBoundStore } from "zustand";
import { CONNECTION_GAP_EVENT } from "../app/gateway-connection.ts";
import { gatewayEventBus } from "../gateway/event-bus.ts";
import type { GatewayFrame } from "../gateway/frames.ts";
import { createActivityBuffer, type ActivityBuffer } from "./activityBuffer.ts";
import {
  applyAttentionFrame,
  EMPTY_ATTENTION_STATE,
  type AttentionState,
} from "./attentionStore.ts";
import { applyBootFrame, EMPTY_BOOT_STATE, type BootState } from "./bootStore.ts";
import { createBotsStore, type BotsStore } from "./botsStore.ts";
import {
  applyChatFrame,
  applySessionMessage,
  EMPTY_CHAT_STATE,
  type ChatState,
} from "./chatStore.ts";
import {
  applyCoordinationFrame,
  EMPTY_COORDINATION_STATE,
  type CoordinationState,
} from "./coordinationStore.ts";
import { createDraftStore, type DraftState } from "./draftStore.ts";
import { createInboxStore, type InboxState, type InboxStore } from "./inboxStore.ts";
import { applyPresenceFrame, EMPTY_PRESENCE_STATE, type PresenceState } from "./presenceStore.ts";
import { createUiUserStore, type UiUserState } from "./uiUserStore.ts";

// The app-wide stores and the one place every gateway event flows through (spec 9.5: one
// connection, one bus, the stores in a fixed order). main.tsx hands `dispatch` to the
// connection as its event hook; the seq-gap listener is the re-pull hook of spec 9.7.

export type AppStores = {
  // The bound stores (getState/setState/subscribe) — state-held actions go through getState().
  bots: UseBoundStore<StoreApi<BotsStore>>;
  /** The bot page's conversation (one session at a time; frames for other sessions are no-ops). */
  chat: UseBoundStore<StoreApi<ChatState>>;
  attention: UseBoundStore<StoreApi<AttentionState>>;
  coordination: UseBoundStore<StoreApi<CoordinationState>>;
  /** The latest gateway presence snapshot (the 概览 presence count). */
  presence: UseBoundStore<StoreApi<PresenceState>>;
  /** Whether the gateway is still starting; a queued turn says so while it is. */
  boot: UseBoundStore<StoreApi<BootState>>;
  /** The inbox's view state (the fold of 「已处理」), shared by its selector column and its page. */
  inbox: UseBoundStore<StoreApi<InboxStore>>;
  /** Who is using this Control UI (U3): the registry list, the connection's user, the entrance. */
  uiUser: UseBoundStore<StoreApi<UiUserState>>;
  /** What the user has in hand, per conversation (spec §14.4). */
  drafts: UseBoundStore<StoreApi<DraftState>>;
  activity: ActivityBuffer;
  /** Pushes one frame through the stores and onto the bus. */
  dispatch: (frame: GatewayFrame) => void;
  /** The seq-gap re-pull hook (spec 9.7): the owner re-runs the hello pull through this. */
  onGap: (handler: () => void) => () => void;
};

export function createAppStores(): AppStores {
  const bots = createBotsStore();
  const chat = create<ChatState>()(() => EMPTY_CHAT_STATE);
  const attention = create<AttentionState>()(() => EMPTY_ATTENTION_STATE);
  const coordination = create<CoordinationState>()(() => EMPTY_COORDINATION_STATE);
  const presence = create<PresenceState>()(() => EMPTY_PRESENCE_STATE);
  const boot = create<BootState>()(() => EMPTY_BOOT_STATE);
  const inbox = createInboxStore();
  const uiUser = createUiUserStore();
  const drafts = createDraftStore();
  const activity = createActivityBuffer();
  const gapHandlers = new Set<() => void>();
  const dispatch = (frame: GatewayFrame) => {
    gatewayEventBus.emit(frame);
    // The zustand bound store carries only getState/setState/subscribe; `ingest` is state.
    bots.getState().ingest(frame);
    chat.setState((state) => applyChatFrame(state, frame));
    // A streamed frame is not a row: only the gateway's own `session.message` lands in the
    // conversation. A `chat` frame carries a session key and an assistant message too, and let
    // through here every delta became an id-less row of the conversation (found 2026-12-26) —
    // the "saves of a streaming message" the timeline was hiding were these.
    if (frame.event === "session.message") {
      chat.setState((state) => applySessionMessage(state, frame.payload as never));
    }
    attention.setState((state) => applyAttentionFrame(state, frame));
    coordination.setState((state) => applyCoordinationFrame(state, frame));
    presence.setState((state) => applyPresenceFrame(state, frame));
    boot.setState((state) => applyBootFrame(state, frame));
    activity.push(frame);
  };
  gatewayEventBus.on(CONNECTION_GAP_EVENT, () => {
    for (const handler of Array.from(gapHandlers)) {
      handler();
    }
  });
  return {
    bots,
    chat,
    attention,
    coordination,
    presence,
    boot,
    inbox,
    uiUser,
    drafts,
    activity,
    dispatch,
    onGap: (handler) => {
      gapHandlers.add(handler);
      return () => {
        gapHandlers.delete(handler);
      };
    },
  };
}

export type {
  AttentionState,
  BootState,
  CoordinationState,
  ChatState,
  InboxState,
  PresenceState,
  UiUserState,
};

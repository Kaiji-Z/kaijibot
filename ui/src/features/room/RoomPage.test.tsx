// @vitest-environment-options {"url": "http://127.0.0.1:5174/room?id=r1"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureGatewayConnection,
  CONNECTION_LOST_EVENT,
  getGatewayConnection,
} from "../../app/gateway-connection.ts";
import { hostBack } from "../../app/host-back.ts";
import { i18n } from "../../i18n/index.ts";
import { EMPTY_COORDINATION_STATE } from "../../state/coordinationStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
import { installFakeLayoutMedia } from "../../test-fixtures/fake-match-media.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { roomFeatures } from "./room-features.ts";
import { RoomsPage } from "./RoomsPage.tsx";

// The room view (§5.7): one merged timeline over both member sessions (the user's broadcast
// shows ONCE with 发给 …, §7.5), the @-chip composer (chips → toAgentIds; none → []) and the
// dissolve confirm (rooms.delete with deleteSessions false by default).

let sockets: InstalledFakeWebSocket;
/** Installed by the tests that pin a layout; restored with the rest. */
let media: ReturnType<typeof installFakeLayoutMedia> | null = null;

const ROOM = {
  id: "r1",
  name: "发布小组",
  memberAgentIds: ["main", "writer"],
  defaultAgentId: "main",
  sessionKeys: { main: "agent:main:room-r1", writer: "agent:writer:room-r1" },
  createdAtMs: 1,
  updatedAtMs: 1,
};

const briefFor = (text: string, to: string) =>
  `【房间：发布小组】成员：main、writer。这句话由用户在房间里发出，发给：${to}。\n其他成员在这个房间里的对话：writer=agent:writer:room-r1\n\n${text}`;

/** Answers every unanswered chat.history frame with the session's scripted messages. */
function answerHistories(bySession: Record<string, unknown>) {
  const socket = sockets.last();
  const answered = new Set<string>();
  for (const frame of socket.sentFrames()) {
    const typed = frame as { id?: string; method?: string; params?: { sessionKey?: string } };
    if (typed.method !== "chat.history" || !typed.id || answered.has(typed.id)) {
      continue;
    }
    answered.add(typed.id);
    const messages = bySession[typed.params?.sessionKey ?? ""];
    socket.receive({
      type: "res",
      id: typed.id,
      ok: true,
      payload: { messages: messages ?? [] },
    });
  }
}

const sentMethods = () =>
  sockets
    .last()
    .sentFrames()
    .map((frame) => (frame as { method?: string }).method ?? frame.event);

async function handshake() {
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(sentMethods()).toContain("connect");
  });
  const connect = socket
    .sentFrames()
    .find((frame) => (frame as { method?: string }).method === "connect")!;
  socket.receive({
    type: "res",
    id: (connect as { id: string }).id,
    ok: true,
    payload: {
      type: "hello-ok",
      protocol: 3,
      server: { version: "t" },
      features: { methods: [], events: [] },
    },
  });
  await act(async () => {});
}

function answerLast(method: string, payload: unknown) {
  const socket = sockets.last();
  const frame = socket
    .sentFrames()
    .filter((candidate) => (candidate as { method?: string }).method === method)
    .at(-1) as { id: string } | undefined;
  if (!frame) {
    throw new Error(`no ${method} frame to answer`);
  }
  socket.receive({ type: "res", id: frame.id, ok: true, payload });
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  media?.restore();
  media = null;
  roomFeatures.stream = true;
  vi.restoreAllMocks();
});

function renderRoom() {
  const stores = createAppStores();
  stores.bots.getState().agentList({
    bots: [
      { id: "main", name: "总管", isDefault: true },
      { id: "writer", name: "writer" },
    ],
    defaultId: "main",
  });
  stores.coordination.setState(() => ({
    ...EMPTY_COORDINATION_STATE,
    loaded: true,
    rooms: [ROOM],
  }));
  render(
    <StoresProvider value={stores}>
      <RoomsPage />
    </StoresProvider>,
  );
  return stores;
}

describe("RoomPage", () => {
  it("the page draws no back of its own on any layout: the top bar's button is the way back", () => {
    // The header's bare arrow (the phone and the narrow layout only) was a second look for the
    // same step as the top bar's 「‹ 房间」 (2026-12-27, AppShell.test.tsx).
    media = installFakeLayoutMedia("wide");
    renderRoom();
    expect(screen.queryByTestId("room-back")).toBeNull();
    for (const layout of ["narrow", "phone"] as const) {
      act(() => {
        media!.set(layout);
      });
      expect(screen.queryByTestId("room-back"), layout).toBeNull();
      expect(screen.getByTestId("room-menu"), layout).toBeTruthy();
    }
  });

  it("an open header menu is what the host's back key closes first", async () => {
    renderRoom();
    await handshake();
    fireEvent.click(screen.getByTestId("room-menu"));
    expect(screen.getByTestId("room-menu-members")).toBeTruthy();
    act(() => {
      expect(hostBack()).toBe(true);
    });
    expect(screen.queryByTestId("room-menu-members")).toBeNull();
  });

  it("merges both member sessions: the broadcast shows once, marked 发给 …; bots' replies follow", async () => {
    renderRoom();
    await handshake();
    await waitFor(() => {
      expect(
        sockets
          .last()
          .sentFrames()
          .filter((frame) => (frame as { method?: string }).method === "chat.history"),
      ).toHaveLength(2);
    });
    answerHistories({
      "agent:main:room-r1": [
        {
          role: "user",
          content: briefFor("开始吧", "main"),
          timestamp: 1000,
          messageId: "u1",
        },
        {
          role: "assistant",
          content: "main 的回答",
          timestamp: 2000,
          messageId: "a1",
        },
      ],
      "agent:writer:room-r1": [
        {
          role: "user",
          content: briefFor("开始吧", "writer"),
          timestamp: 1100,
          messageId: "u2",
        },
        {
          role: "assistant",
          content: "writer 的回答",
          timestamp: 2500,
          messageId: "a2",
        },
      ],
    });
    // One user bubble (not two), carrying the 发给 annotation with both names.
    await waitFor(() => {
      expect(screen.getAllByTestId("room-user-bubble")).toHaveLength(1);
    });
    expect(screen.getByTestId("room-sent-to").textContent).toBe("发给 总管、writer");
    expect(screen.getByTestId("room-user-bubble").textContent).toContain("开始吧");
    // Both bots' turns show with their names; the brief line never shows.
    const botBubbles = screen.getAllByTestId("room-bot-bubble");
    expect(botBubbles).toHaveLength(2);
    expect(botBubbles.map((bubble) => bubble.textContent).join("|")).toContain("main 的回答");
    expect(screen.getByTestId("room-timeline").textContent).not.toContain("【房间：");
    expect(screen.getByTestId("room-timeline").textContent).toContain("writer 的回答");
  });

  it("the composer: chips → toAgentIds; no chips → [] (the default bot routes it)", async () => {
    renderRoom();
    await handshake();
    const input = screen.getByTestId("room-input");
    // No chips yet: the hint names the default bot and the send passes an empty array.
    expect(screen.getByTestId("room-hint").textContent).toContain("总管");
    fireEvent.change(input, { target: { value: "先把计划列出来" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(sentMethods()).toContain("rooms.send"));
    let frame = sockets
      .last()
      .sentFrames()
      .filter((candidate) => (candidate as { method?: string }).method === "rooms.send")
      .at(-1) as { params?: { roomId?: string; message?: string; toAgentIds?: string[] } };
    expect(frame.params).toEqual({ roomId: "r1", message: "先把计划列出来", toAgentIds: [] });
    answerLast("rooms.send", {
      results: [{ agentId: "main", sessionKey: "agent:main:room-r1", status: "started" }],
    });
    // Flush the send's state updates (box cleared, chips reset) before composing the next one.
    await act(async () => {});

    // @ writer arms a chip; the hint is replaced; the send carries the chip.
    fireEvent.change(input, { target: { value: "@wri" } });
    fireEvent.click(screen.getByTestId("room-mention-writer"));
    expect(screen.getByTestId("room-chips").textContent).toContain("@writer");
    expect(screen.queryByTestId("room-hint")).toBeNull();
    fireEvent.change(input, { target: { value: "writer 你来润色" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => {
      const frames = sockets
        .last()
        .sentFrames()
        .filter((candidate) => (candidate as { method?: string }).method === "rooms.send");
      expect(frames.length).toBeGreaterThanOrEqual(2);
    });
    frame = sockets
      .last()
      .sentFrames()
      .filter((candidate) => (candidate as { method?: string }).method === "rooms.send")
      .at(-1) as typeof frame;
    expect(frame.params).toEqual({
      roomId: "r1",
      message: "writer 你来润色",
      toAgentIds: ["writer"],
    });
  });

  it("dissolve asks first and deletes the record, keeping the member sessions", async () => {
    renderRoom();
    await handshake();
    fireEvent.click(screen.getByTestId("room-menu"));
    fireEvent.click(screen.getByTestId("room-menu-dissolve"));
    // The confirm names the room and the sessions' fate before anything is sent.
    expect(screen.getByTestId("room-dissolve-sessions")).toBeDefined();
    expect(sentMethods()).not.toContain("rooms.delete");
    fireEvent.click(screen.getByTestId("room-dissolve-confirm"));
    await waitFor(() => expect(sentMethods()).toContain("rooms.delete"));
    const frame = sockets
      .last()
      .sentFrames()
      .filter((candidate) => (candidate as { method?: string }).method === "rooms.delete")
      .at(-1) as { params?: { roomId?: string; deleteSessions?: boolean } };
    expect(frame.params).toEqual({ roomId: "r1", deleteSessions: false });
  });
});

// A member's reply on its way (2026-12-27). The bot page had streamed since 2026-12-20; a room
// showed nothing of a reply until its final landed — then the final and, a moment later, the
// saved rows beside it.
describe("RoomPage: a member's reply on its way", () => {
  const MAIN = "agent:main:room-r1";
  const WRITER = "agent:writer:room-r1";
  let stores: ReturnType<typeof createAppStores> | null = null;

  // Through the app's own dispatch, as the connection delivers a frame: the stores and the bus.
  const emit = (event: string, payload: unknown) =>
    act(() => {
      stores!.dispatch({ type: "event", event, payload } as never);
    });
  const chat = (payload: Record<string, unknown>) => emit("chat", payload);
  const delta = (sessionKey: string, runId: string, text: string, at = 2000) =>
    chat({
      sessionKey,
      state: "delta",
      runId,
      message: { role: "assistant", content: text, timestamp: at },
    });
  const mirror = (sessionKey: string, messageId: string, text: string, at: number) =>
    emit("session.message", {
      sessionKey,
      message: { role: "assistant", content: text, timestamp: at, messageId },
    });
  /** How many times the timeline says a word. */
  const mentions = (word: string) =>
    (screen.getByTestId("room-timeline").textContent?.match(new RegExp(word, "g")) ?? []).length;
  /** The timeline's children by kind, top to bottom. */
  const shape = () =>
    [...screen.getByTestId("room-timeline").children].map(
      (element) =>
        (element as HTMLElement).dataset.testid ??
        (element.classList.contains("room-bubble") ? "bubble" : "row"),
    );

  async function openWithBroadcast() {
    stores = renderRoom();
    await handshake();
    await waitFor(() => {
      expect(
        sockets
          .last()
          .sentFrames()
          .filter((frame) => (frame as { method?: string }).method === "chat.history"),
      ).toHaveLength(2);
    });
    answerHistories({
      [MAIN]: [
        { role: "user", content: briefFor("开始吧", "main"), timestamp: 1000, messageId: "u1" },
      ],
      [WRITER]: [
        { role: "user", content: briefFor("开始吧", "writer"), timestamp: 1100, messageId: "u2" },
      ],
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("room-user-bubble")).toHaveLength(1);
    });
  }

  it("the words show live under the member's name, typeset; a saved row does not show them twice; the final ends the stream", async () => {
    await openWithBroadcast();
    delta(MAIN, "run-1", "发布说明**在整理**，");
    const live = await screen.findByTestId("room-streaming-bubble");
    expect(live.textContent).toContain("总管");
    // Typeset like every reply: the stars are bold.
    expect(live.querySelector("strong")?.textContent).toBe("在整理");
    expect(live.classList.contains("bubble--streaming")).toBe(true);
    // Under the run's block, which says the bot is writing (not thinking).
    expect(shape()).toEqual(["room-user-bubble", "activity-block", "room-streaming-bubble"]);
    expect(screen.getByTestId("activity-block").textContent).toContain("处理");

    // The gateway saves the streaming message; its row lands through the mirror. The bubble
    // stands for it.
    mirror(MAIN, "a1", "发布说明**在整理**，", 2100);
    expect(shape()).toEqual(["room-user-bubble", "activity-block", "room-streaming-bubble"]);
    expect(mentions("在整理")).toBe(1);

    // The final: the stream ends, the block says the reply — once.
    chat({
      sessionKey: MAIN,
      state: "final",
      runId: "run-1",
      message: { role: "assistant", content: "发布说明**在整理**，马上好。", timestamp: 2200 },
    });
    await waitFor(() => {
      expect(screen.queryByTestId("room-streaming-bubble")).toBeNull();
    });
    expect(screen.getByTestId("activity-final").textContent).toContain("马上好");
    expect(mentions("马上好")).toBe(1);

    // The reply's own row lands: it renders, the block lets go of the final.
    mirror(MAIN, "a2", "发布说明**在整理**，马上好。", 2200);
    await waitFor(() => {
      expect(screen.queryByTestId("activity-final")).toBeNull();
    });
    const replies = screen.getAllByTestId("room-bot-bubble");
    expect(replies).toHaveLength(1);
    expect(replies[0]?.textContent).toContain("总管");
    expect(replies[0]?.querySelector("strong")?.textContent).toBe("在整理");
    expect(mentions("马上好")).toBe(1);
  });

  it("several members write at once: each under its own name", async () => {
    await openWithBroadcast();
    delta(MAIN, "run-1", "总管在写");
    delta(WRITER, "run-2", "writer 在写");
    await waitFor(() => {
      expect(screen.getAllByTestId("room-streaming-bubble")).toHaveLength(2);
    });
    const names = screen
      .getAllByTestId("room-streaming-bubble")
      .map((bubble) => bubble.querySelector(".room-bubble__name")?.textContent);
    expect(names).toEqual(["总管", "writer"]);
  });

  // Frames as a client that declared `chat-deltas` gets them (2026-12-27): the words not shown
  // before and where they start. A dropped frame leaves the next one ahead of what is shown:
  // the room asks the gateway (`chat.snapshot`) instead of showing a reply with a hole.
  it("a dropped frame: the room asks the gateway for the words, and the reply is whole", async () => {
    await openWithBroadcast();
    const piece = (seq: number, from: number, text: string) =>
      chat({ sessionKey: MAIN, state: "delta", runId: "run-1", seq, delta: { from, text } });
    piece(10, 0, "发布说明");
    await screen.findByTestId("room-streaming-bubble");
    // piece(11, 4, "**在整理**，") never arrived (a slow socket's frame was skipped).
    piece(12, 12, "马上就好。");
    await waitFor(() => {
      const ask = sockets
        .last()
        .sentFrames()
        .find((frame) => (frame as { method?: string }).method === "chat.snapshot");
      expect(ask).toMatchObject({ params: { sessionKey: MAIN, runId: "run-1" } });
    });
    // Nothing is glued over the hole.
    expect(screen.getByTestId("room-streaming-bubble").textContent).not.toContain("马上就好");

    answerLast("chat.snapshot", { runId: "run-1", text: "发布说明**在整理**，" });
    await waitFor(() => {
      expect(screen.getByTestId("room-streaming-bubble").innerHTML).toContain(
        "<strong>在整理</strong>",
      );
    });

    chat({
      sessionKey: MAIN,
      state: "final",
      runId: "run-1",
      message: { content: "发布说明**在整理**，马上就好。", timestamp: 2100 },
    });
    await waitFor(() => {
      expect(screen.queryByTestId("room-streaming-bubble")).toBeNull();
    });
    expect(mentions("在整理")).toBe(1);
    expect(mentions("马上就好")).toBe(1);
  });

  // The frames behind the hole are gaps too, and must not each start an ask. The room's key was
  // a fresh object every time, so "one ask at a time" never held here: a slow socket got one
  // `chat.snapshot` per frame (review of 2026-12-27).
  it("the words behind a dropped frame are asked for once, however many frames come behind it", async () => {
    await openWithBroadcast();
    const piece = (seq: number, from: number, text: string) =>
      chat({ sessionKey: MAIN, state: "delta", runId: "run-1", seq, delta: { from, text } });
    const asks = () =>
      sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.snapshot");
    piece(10, 0, "发布说明");
    await screen.findByTestId("room-streaming-bubble");
    // piece(11, 4, …) never arrived; every frame behind it starts past what is shown.
    piece(12, 12, "马上就好。");
    piece(13, 17, "谢谢。");
    piece(14, 20, "完成。");
    await waitFor(() => {
      expect(asks()).toHaveLength(1);
    });
    // A stray second ask would have gone out by now.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(asks()).toHaveLength(1);
    expect(asks()[0]).toMatchObject({ params: { sessionKey: MAIN, runId: "run-1" } });
  });

  // An answer that lands after its reply ended brings no stream back: the room writes a stream's
  // words only while that stream is on. It is a per-run guard on purpose — a blanket reset, as
  // the bot page does, would also cancel a sibling member's ask in flight.
  it("an answer that lands after the reply ended brings no stream back", async () => {
    await openWithBroadcast();
    const piece = (seq: number, from: number, text: string) =>
      chat({ sessionKey: MAIN, state: "delta", runId: "run-1", seq, delta: { from, text } });
    const asks = () =>
      sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.snapshot");
    piece(10, 0, "发布说明");
    await screen.findByTestId("room-streaming-bubble");
    piece(12, 12, "马上就好。");
    await waitFor(() => {
      expect(asks()).toHaveLength(1);
    });

    chat({
      sessionKey: MAIN,
      state: "final",
      runId: "run-1",
      message: { content: "发布说明**在整理**，马上就好。", timestamp: 2100 },
    });
    await waitFor(() => {
      expect(screen.queryByTestId("room-streaming-bubble")).toBeNull();
    });

    answerLast("chat.snapshot", { runId: "run-1", text: "发布说明**在整理**，" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByTestId("room-streaming-bubble")).toBeNull();
    expect(mentions("在整理")).toBe(1);
    expect(mentions("马上就好")).toBe(1);
  });

  it("an aborted or failed run ends its stream; nothing stays behind", async () => {
    await openWithBroadcast();
    delta(MAIN, "run-1", "写到一半");
    await screen.findByTestId("room-streaming-bubble");
    chat({ sessionKey: MAIN, state: "aborted", runId: "run-1" });
    await waitFor(() => {
      expect(screen.queryByTestId("room-streaming-bubble")).toBeNull();
    });
  });

  it("the socket that carried the stream is gone: the bubble goes with it", async () => {
    await openWithBroadcast();
    delta(MAIN, "run-1", "写到一半");
    await screen.findByTestId("room-streaming-bubble");
    emit(CONNECTION_LOST_EVENT, { error: null, errorCode: null });
    await waitFor(() => {
      expect(screen.queryByTestId("room-streaming-bubble")).toBeNull();
    });
  });

  it("the timeline follows a reply that streams, unless the reader is up in the history", async () => {
    await openWithBroadcast();
    const timeline = screen.getByTestId("room-timeline");
    let height = 500;
    Object.defineProperty(timeline, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(timeline, "clientHeight", { configurable: true, get: () => 200 });
    // Reading up in the history: the place is the reader's; the reply's first words do not
    // pull them down.
    timeline.scrollTop = 0;
    fireEvent.scroll(timeline);
    delta(MAIN, "run-1", "第一段");
    await screen.findByTestId("room-streaming-bubble");
    expect(timeline.scrollTop).toBe(0);
    // Back at the bottom: the reply's growth is followed.
    timeline.scrollTop = 260;
    fireEvent.scroll(timeline);
    height = 900;
    delta(MAIN, "run-1", "第一段，第二段");
    await waitFor(() => {
      expect(screen.getByTestId("room-streaming-bubble").textContent).toContain("第二段");
    });
    expect(timeline.scrollTop).toBe(900);
  });

  it("the switch off: a reply shows as before, only once it has landed", async () => {
    roomFeatures.stream = false;
    await openWithBroadcast();
    delta(MAIN, "run-1", "发布说明在整理");
    mirror(MAIN, "a1", "发布说明在整理", 2100);
    await act(async () => {});
    expect(screen.queryByTestId("room-streaming-bubble")).toBeNull();
    expect(screen.getByTestId("room-bot-bubble").textContent).toContain("发布说明在整理");
  });
});

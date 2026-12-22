// @vitest-environment-options {"url": "http://127.0.0.1:5174/room?id=r1"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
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
  it("the back-to-list button is the phone's and the narrow layout's step; from 960 the list stands in the selector column", () => {
    media = installFakeLayoutMedia("wide");
    renderRoom();
    expect(screen.queryByTestId("room-back")).toBeNull();
    act(() => {
      media!.set("narrow");
    });
    expect(screen.getByTestId("room-back")).toBeTruthy();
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

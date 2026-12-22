// @vitest-environment-options {"url": "http://127.0.0.1:5174/room"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { i18n } from "../../i18n/index.ts";
import { EMPTY_COORDINATION_STATE } from "../../state/coordinationStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { RoomsPage } from "./RoomsPage.tsx";

// The list view (§5.7): the rooms from the coordination store, 新建房间 → the create drawer
// whose confirm fires rooms.create with the picked members and default bot.

let sockets: InstalledFakeWebSocket;

function answer(method: string, payload: unknown) {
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
  vi.restoreAllMocks();
});

function renderWithStores() {
  const stores = createAppStores();
  stores.bots.getState().agentList({
    bots: [
      { id: "main", name: "总管", isDefault: true },
      { id: "writer", name: "writer" },
    ],
    defaultId: "main",
  });
  render(
    <StoresProvider value={stores}>
      <RoomsPage />
    </StoresProvider>,
  );
  return stores;
}

describe("RoomList", () => {
  it("shows the empty note and then the rooms from the coordination store", async () => {
    const stores = renderWithStores();
    expect(screen.getByTestId("rooms-empty").textContent).toContain("还没有房间");
    stores.coordination.setState(() => ({
      ...EMPTY_COORDINATION_STATE,
      loaded: true,
      rooms: [
        {
          id: "r1",
          name: "发布小组",
          memberAgentIds: ["main", "writer"],
          defaultAgentId: "main",
          sessionKeys: {
            main: "agent:main:room-r1",
            writer: "agent:writer:room-r1",
          },
          createdAtMs: 1,
          updatedAtMs: 1,
        },
      ],
    }));
    await act(async () => {});
    const card = screen.getByTestId("room-card-r1");
    expect(card.getAttribute("href")).toBe("room?id=r1");
    expect(card.textContent).toContain("发布小组");
    expect(card.textContent).toContain("2 个 bot");
  });

  it("the create drawer fires rooms.create with ≥2 members and the default bot", async () => {
    const stores = renderWithStores();
    await handshake();
    fireEvent.click(screen.getByTestId("rooms-new"));
    fireEvent.change(screen.getByTestId("room-name-input"), { target: { value: "发布小组" } });
    // Not ready with fewer than two members.
    expect((screen.getByTestId("room-create") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("room-member-main"));
    expect((screen.getByTestId("room-create") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("room-member-writer"));
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(sentMethods()).toContain("rooms.create"));
    const frame = sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === "rooms.create")
      .at(-1) as { params?: { name?: string; memberAgentIds?: string[]; defaultAgentId?: string } };
    expect(frame.params).toEqual({
      name: "发布小组",
      memberAgentIds: ["main", "writer"],
      // The default falls to the first member when not picked explicitly.
      defaultAgentId: "main",
    });
    answer("rooms.create", {
      room: {
        id: "r9",
        name: "发布小组",
        memberAgentIds: ["main", "writer"],
        defaultAgentId: "main",
        sessionKeys: { main: "agent:main:room-r9", writer: "agent:writer:room-r9" },
        createdAtMs: 1,
        updatedAtMs: 1,
      },
    });
    await act(async () => {});
    // The create navigated to the new room (?id=r9); once the coordination store carries it
    // (the coordination.changed path), the room page itself renders.
    stores.coordination.setState(() => ({
      ...EMPTY_COORDINATION_STATE,
      loaded: true,
      rooms: [
        {
          id: "r9",
          name: "发布小组",
          memberAgentIds: ["main", "writer"],
          defaultAgentId: "main",
          sessionKeys: { main: "agent:main:room-r9", writer: "agent:writer:room-r9" },
          createdAtMs: 1,
          updatedAtMs: 1,
        },
      ],
    }));
    await act(async () => {});
    expect(screen.getByTestId("room-timeline")).toBeDefined();
    expect(screen.getByTestId("room-composer")).toBeDefined();
    expect(screen.getByTestId("room-menu")).toBeDefined();
  });
});

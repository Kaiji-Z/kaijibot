// @vitest-environment-options {"url": "http://127.0.0.1:5174/bot?id=main"}
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { BotPage } from "./BotPage.tsx";

// T2.5 regression: the history pull fires only after the handshake — a mount-time pull runs
// before the hello and is rejected with "gateway not connected" (the live empty-timeline bug).

let sockets: InstalledFakeWebSocket;
let stores: ReturnType<typeof createAppStores>;

async function handshake() {
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(
      socket.sentFrames().some((frame) => (frame as { method?: string }).method === "connect"),
    ).toBe(true);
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

const sentMethods = () =>
  sockets
    .last()
    .sentFrames()
    .map((frame) => (frame as { method?: string }).method ?? frame.event);

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
  stores = createAppStores();
  render(
    <StoresProvider value={stores}>
      <BotPage />
    </StoresProvider>,
  );
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

describe("BotPage history pull", () => {
  it("waits for the hello before pulling chat.history", async () => {
    // Mount happens before the socket opens: no requests yet (they would be rejected).
    expect(sentMethods()).not.toContain("chat.history");
    await handshake();
    await waitFor(() => {
      const frames = sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.history");
      expect(frames).toHaveLength(1);
      expect((frames[0] as { params?: { sessionKey?: string } }).params?.sessionKey).toBe(
        "agent:main:main",
      );
    });
    expect(screen.getByTestId("composer")).toBeDefined();
  });

  it("opens the bot's OWN conversation even when a room or subagent session of it was active last", async () => {
    // 2026-12-21: the page took the first session row carrying the bot's id, so `?id=main`
    // opened — and sent into — a room's session or a subagent child whenever one was the most
    // recently active; the bot's own conversation almost never showed.
    act(() => {
      stores.bots.setState((state) => ({
        ...state,
        rows: {
          "agent:main:dashboard:eb02": {
            key: "agent:main:dashboard:eb02",
            kind: "direct",
            updatedAt: 5_000,
          },
          "agent:main:subagent:e776": {
            key: "agent:main:subagent:e776",
            kind: "direct",
            updatedAt: 9_000,
          },
        },
      }));
    });
    await handshake();
    await waitFor(() => {
      const frames = sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.history");
      expect(frames).toHaveLength(1);
      expect((frames[0] as { params?: { sessionKey?: string } }).params?.sessionKey).toBe(
        "agent:main:main",
      );
    });
    const subscribe = sockets
      .last()
      .sentFrames()
      .find((frame) => (frame as { method?: string }).method === "sessions.messages.subscribe");
    expect((subscribe as { params?: { key?: string } }).params?.key).toBe("agent:main:main");
  });
});

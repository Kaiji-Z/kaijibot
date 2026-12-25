import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../i18n/index.ts";
import { useConnectionStore } from "../state/connectionStore.ts";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../test-fixtures/fake-websocket.ts";
import { ConnectionStatusBadge } from "./ConnectionStatusBadge.tsx";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";

// The real connection with the copied client over a scripted WebSocket: the badge has to follow
// the store from connecting to connected and back, in the language i18n has.

const HELLO = {
  type: "hello-ok",
  protocol: 3,
  server: { version: "2026.12.17" },
  features: { methods: ["agents.list"], events: ["chat"] },
};

let sockets: InstalledFakeWebSocket;
let local: InstalledStorage;
let session: InstalledStorage;

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  session = installFakeStorage("sessionStorage");
  sockets = installFakeWebSocket();
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  local.restore();
  session.restore();
  vi.restoreAllMocks();
});

describe("ConnectionStatusBadge", () => {
  it("shows connecting, then connected with the gateway version", async () => {
    render(<ConnectionStatusBadge />);
    expect(screen.getByTestId("connection-label").textContent).toBe("Connecting");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    const socket = sockets.last();
    socket.open();
    socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n" } });
    await waitFor(() => expect(socket.sent.length).toBeGreaterThan(0));
    const connect = socket.lastSentFrame as unknown as { id: string };
    expect(socket.url).toBe("ws://127.0.0.1:5174/ws");
    socket.receive({ type: "res", id: connect.id, ok: true, payload: HELLO });

    await waitFor(() =>
      expect(screen.getByTestId("connection-label").textContent).toBe("Connected"),
    );
    expect(screen.getByTestId("connection-version").textContent).toBe("v2026.12.17");
    expect(document.querySelector("header")?.dataset.connectionStatus).toBe("connected");
    // The parts the stylesheet's single-line contract is written against (topbar-layout.test.ts):
    // the word, and the secondary detail that gives way before it.
    expect(screen.getByTestId("connection-label").className).toContain("connection-status__label");
    expect(screen.getByTestId("connection-version").className).toContain(
      "connection-status__version",
    );
    expect(screen.getByTestId("connection-version").className).toContain(
      "connection-status__detail",
    );
  });

  it("says the connection is lost and offers a retry that connects again", async () => {
    render(<ConnectionStatusBadge />);
    const socket = sockets.last();
    socket.open();
    socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n" } });
    await waitFor(() => expect(socket.sent.length).toBeGreaterThan(0));
    socket.receive({
      type: "res",
      id: (socket.lastSentFrame as unknown as { id: string }).id,
      ok: true,
      payload: HELLO,
    });
    await waitFor(() =>
      expect(screen.getByTestId("connection-label").textContent).toBe("Connected"),
    );

    socket.dropped(1006, "gone");
    await waitFor(() =>
      expect(screen.getByTestId("connection-label").textContent).toBe("Connection lost"),
    );
    expect(screen.getByTestId("connection-retry-in").textContent).toMatch(/^\d+s$/);
    expect(screen.getByTestId("connection-retry-in").className).toContain(
      "connection-status__countdown",
    );
    expect(screen.getByTestId("connection-retry-in").className).toContain(
      "connection-status__detail",
    );
    expect(sockets.count()).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    // A retry the user asked for is a fresh first attempt, so the word goes back to connecting.
    expect(screen.getByTestId("connection-label").textContent).toBe("Connecting");
    expect(screen.queryByTestId("connection-retry-in")).toBeNull();
    expect(sockets.count()).toBe(2);
  });

  it("switches its words when the locale changes, not when the browser language does", async () => {
    render(<ConnectionStatusBadge />);
    expect(screen.getByTestId("connection-label").textContent).toBe("Connecting");
    expect(screen.queryByRole("button")).toBeNull();
    await i18n.setLocale("zh-CN");
    expect(screen.getByTestId("connection-label").textContent).toBe("连接中");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

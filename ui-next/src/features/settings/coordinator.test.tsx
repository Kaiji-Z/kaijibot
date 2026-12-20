// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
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
import { CoordinatorSection } from "./coordinator.tsx";

// §7.6: the settings picker writes coordination.setOrchestrator with the chosen bot, and
// `null` (回到默认 bot) clears the pointer.

let sockets: InstalledFakeWebSocket;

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

function renderSection(coordinatorAgentId: string | null) {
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
    coordinatorAgentId,
  }));
  render(
    <StoresProvider value={stores}>
      <CoordinatorSection />
    </StoresProvider>,
  );
  return stores;
}

describe("CoordinatorSection", () => {
  it("a picked bot goes out as coordination.setOrchestrator", async () => {
    renderSection(null);
    await handshake();
    // The resolved coordinator (the default bot) is pre-checked.
    expect((screen.getByTestId("coordinator-main") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId("coordinator-writer"));
    await waitFor(() => expect(sentMethods()).toContain("coordination.setOrchestrator"));
    const frame = sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === "coordination.setOrchestrator")
      .at(-1) as { params?: { agentId?: string | null } };
    expect(frame.params).toEqual({ agentId: "writer" });
  });

  it("the clear action sends null", async () => {
    renderSection("writer");
    await handshake();
    const clear = screen.getByTestId("coordinator-clear");
    expect(clear).toBeDefined();
    fireEvent.click(clear);
    await waitFor(() => expect(sentMethods()).toContain("coordination.setOrchestrator"));
    const frame = sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === "coordination.setOrchestrator")
      .at(-1) as { params?: { agentId?: string | null } };
    expect(frame.params).toEqual({ agentId: null });
  });
});

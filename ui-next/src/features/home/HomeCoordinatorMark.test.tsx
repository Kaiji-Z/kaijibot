// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { i18n } from "../../i18n/index.ts";
import { EMPTY_COORDINATION_STATE } from "../../state/coordinationStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import { installFakeLayoutMedia } from "../../test-fixtures/fake-match-media.ts";
import { installFakeStorage, type InstalledStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { HomePage } from "./HomePage.tsx";

// §7.6: the home card carries the 总管 mark for the RESOLVED coordinator — the pointer when
// set, the default bot otherwise — so it follows a save (or a clear) immediately.

let local: InstalledStorage;
let sockets: InstalledFakeWebSocket;
let stores: AppStores;

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
  stores = createAppStores();
  stores.bots.getState().agentList({
    bots: [
      { id: "main", name: "总管", isDefault: true },
      { id: "writer", name: "writer" },
    ],
    defaultId: "main",
  });
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  local.restore();
  vi.restoreAllMocks();
});

function boot() {
  const media = installFakeLayoutMedia("wide");
  const view = render(
    <StoresProvider value={stores}>
      <HomePage />
    </StoresProvider>,
  );
  return { view, restore: media.restore };
}

function cardOf(id: string): HTMLElement | null {
  return document.querySelector(`[data-bot-id="${id}"]`);
}

describe("the home coordinator mark", () => {
  it("marks the default bot when no pointer is set, and follows a save", async () => {
    const { restore } = boot();
    // No pointer: main (the default) carries the mark.
    expect(cardOf("main")?.querySelector("[data-testid='coordinator-mark']")).not.toBeNull();
    expect(cardOf("writer")?.querySelector("[data-testid='coordinator-mark']")).toBeNull();

    // The settings save lands in the coordination store (coordination.changed) — the mark moves.
    stores.coordination.setState(() => ({
      ...EMPTY_COORDINATION_STATE,
      loaded: true,
      coordinatorAgentId: "writer",
    }));
    await act(async () => {});
    expect(cardOf("main")?.querySelector("[data-testid='coordinator-mark']")).toBeNull();
    expect(cardOf("writer")?.querySelector("[data-testid='coordinator-mark']")).not.toBeNull();
    restore();
  });

  it("clearing the pointer hands the mark back to the default bot", async () => {
    stores.coordination.setState(() => ({
      ...EMPTY_COORDINATION_STATE,
      loaded: true,
      coordinatorAgentId: "writer",
    }));
    const { restore } = boot();
    expect(cardOf("writer")?.querySelector("[data-testid='coordinator-mark']")).not.toBeNull();
    stores.coordination.setState(() => ({
      ...EMPTY_COORDINATION_STATE,
      loaded: true,
      coordinatorAgentId: null,
    }));
    await act(async () => {});
    expect(cardOf("main")?.querySelector("[data-testid='coordinator-mark']")).not.toBeNull();
    restore();
  });
});

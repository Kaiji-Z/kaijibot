// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AttentionItem } from "../domain/types.ts";
import { i18n } from "../i18n/index.ts";
import { useConnectionStore } from "../state/connectionStore.ts";
import { StoresProvider } from "../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../state/stores.ts";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import { installFakeStorage } from "../test-fixtures/fake-storage.ts";
import { installFakeWebSocket } from "../test-fixtures/fake-websocket.ts";
import { AppShell } from "./AppShell.tsx";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";

// Spec 5.4's badge expectation: the tab shows the number of open items and it disappears
// when the last one is handled.

function badgeItem(id: string): AttentionItem {
  return {
    id,
    kind: "run.error",
    status: "open",
    createdAt: Date.now() - 1000,
    updatedAt: Date.now() - 1000,
    detail: {},
  };
}

let stores: AppStores;

beforeEach(async () => {
  installFakeStorage("localStorage");
  installFakeWebSocket();
  installFakeLayoutMedia("wide");
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
});

describe("AppShell inbox badge", () => {
  it("hidden while there are no open items", () => {
    render(
      <StoresProvider value={stores}>
        <AppShell />
      </StoresProvider>,
    );
    const badge = screen.getByTestId("nav-inbox-badge");
    expect(badge.hidden).toBe(true);
  });

  it("shows the open count and clears it when the last item is handled", () => {
    render(
      <StoresProvider value={stores}>
        <AppShell />
      </StoresProvider>,
    );
    act(() => {
      stores.attention.setState(() => ({ items: [badgeItem("a"), badgeItem("b")], loaded: true }));
    });
    const badge = screen.getByTestId("nav-inbox-badge");
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("2");
    act(() => {
      stores.attention.setState((state) => ({
        items: state.items.map((entry) => ({ ...entry, status: "acknowledged" as const })),
      }));
    });
    expect(badge.hidden).toBe(true);
    expect(badge.textContent).toBe("");
  });
});

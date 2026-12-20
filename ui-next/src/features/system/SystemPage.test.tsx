// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { i18n } from "../../i18n/index.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import {
  installFakeLayoutMedia,
  type InstalledFakeLayoutMedia,
} from "../../test-fixtures/fake-match-media.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { SystemPage } from "./SystemPage.tsx";

// §5.9 layout: phone lists the sections first and enters one (?section=), desktop shows the
// sub-nav beside the content; an unknown section falls back to the placeholder.

const HELLO = {
  type: "hello-ok" as const,
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

let sockets: InstalledFakeWebSocket;
let stores: AppStores;
let layoutMedia: InstalledFakeLayoutMedia;

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  layoutMedia = installFakeLayoutMedia("wide");
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  layoutMedia.restore();
  vi.restoreAllMocks();
  window.history.replaceState(window.history.state, "", "/test/");
  appRouter.navigate("", {}, { replace: true });
});

async function boot() {
  const view = render(
    <StoresProvider value={stores}>
      <SystemPage />
    </StoresProvider>,
  );
  // Sections that fetch (devices/logs/overview) start the connection; the phone section list
  // and the placeholder do not, so the handshake is optional here.
  if (sockets.count() > 0) {
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as {
        type?: string;
        id?: string;
        method?: string;
        params?: unknown;
      };
      if (frame.type === "req" && frame.method === "connect") {
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: HELLO });
        return;
      }
      if (frame.type === "req") {
        socket.receive({
          type: "res",
          id: frame.id ?? "",
          ok: true,
          payload:
            frame.method === "health"
              ? {
                  ok: true,
                  ts: 1,
                  channels: {},
                  channelOrder: [],
                  channelLabels: {},
                  agents: [],
                  sessions: { count: 0, recent: [] },
                }
              : frame.method === "device.pair.list"
                ? { pending: [], paired: [] }
                : { cursor: 0, lines: [] },
        });
      }
    };
    socket.open();
    socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
    await waitFor(() => {
      expect(socket.sentFrames().some((frame) => frame.method === "connect")).toBe(true);
    });
  }
  await act(async () => {});
  return view;
}

describe("SystemPage", () => {
  it("the phone layout lists the sections first and enters one", async () => {
    layoutMedia.set("phone");
    window.history.replaceState(window.history.state, "", "/system");
    await boot();
    expect(screen.getByTestId("system-section-list")).toBeDefined();
    fireEvent.click(screen.getByTestId("system-section-devices"));
    await waitFor(() => {
      expect(window.location.search).toContain("section=devices");
    });
    expect(screen.getByTestId("system-devices")).toBeDefined();
    expect(screen.getByTestId("system-back")).toBeDefined();
  });

  it("the desktop layout shows the sub-nav and the section content together", async () => {
    // The jsdom window is wide by default (the desktop layout).
    window.history.replaceState(window.history.state, "", "/system?section=logs");
    await boot();
    expect(screen.getByTestId("system-section-logs")).toBeDefined();
    expect(screen.getByTestId("system-logs")).toBeDefined();
    expect(screen.queryByTestId("system-back")).toBeNull();
  });

  it("an unknown section shows the placeholder body", async () => {
    window.history.replaceState(window.history.state, "", "/system?section=wizard");
    await boot();
    // No landed section matches; the placeholder keeps the page honest about what exists.
    expect(screen.queryByTestId("system-devices")).toBeNull();
    expect(screen.queryByTestId("system-logs")).toBeNull();
  });
});

// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSelectorColumn } from "../../app/breakpoints.ts";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { useLayout } from "../../app/useLayout.ts";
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
import { SystemNav } from "./SystemNav.tsx";
import { SystemPage } from "./SystemPage.tsx";

// §5.9 layout: the phone lists the sections first and enters one (?section=), desktop shows the
// sub-nav beside the content; an unknown section falls back to the placeholder.
//
// R38 (spec §14.3, §14.7): the sub-nav is the shell's selector column — the page is rendered
// the way the shell shows it (from 960 px the selector stands beside it, with the same test
// ids); on the phone and the narrow layout the page lists the sections itself. The assertions
// are the ones they were.

/** The page as the shell lays it out: the selector column where the layout has one. */
function SystemFixture() {
  const layout = useLayout();
  return (
    <>
      {hasSelectorColumn(layout) ? <SystemNav /> : null}
      <SystemPage />
    </>
  );
}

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
      <SystemFixture />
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
    // The page carries no back of its own: the top bar's button is the way back on every page
    // (AppShell.test.tsx). The page's own read as a filter (「全部分区」) and nobody took it for
    // 「back」 (2026-12-27).
    expect(screen.queryByTestId("system-back")).toBeNull();
  });

  // R38 (spec §14.3): the narrow layout has no selector column either, so it takes the phone's
  // flow — the list first, then the section as a page.
  it("the narrow layout lists the sections first too, and opens one", async () => {
    layoutMedia.set("narrow");
    window.history.replaceState(window.history.state, "", "/system");
    await boot();
    expect(screen.getByTestId("system-section-list")).toBeDefined();
    fireEvent.click(screen.getByTestId("system-section-devices"));
    await waitFor(() => {
      expect(window.location.search).toContain("section=devices");
    });
    expect(screen.getByTestId("system-devices")).toBeDefined();
    // The page carries no back of its own: the top bar's button is the way back on every page
    // (AppShell.test.tsx). The page's own read as a filter (「全部分区」) and nobody took it for
    // 「back」 (2026-12-27).
    expect(screen.queryByTestId("system-back")).toBeNull();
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

  // 2027-01-01 (the 系统 page review, the operator's pick): the list leads with a 常用 row, folds
  // the developer pages under 高级, and no longer ends with the build-time placeholder note.
  it("on the phone the list leads with 常用, folds config and console under 高级, and carries no placeholder note", async () => {
    layoutMedia.set("phone");
    window.history.replaceState(window.history.state, "", "/system");
    await boot();
    const list = screen.getByTestId("system-section-list");
    // The 常用 row: five entries with their own test ids, so the groups keep theirs.
    for (const id of ["overview", "bots", "models", "cognitive", "security"]) {
      expect(screen.getByTestId(`system-quick-${id}`).textContent).toContain(
        i18n.t(`system.section.${id}`),
      );
    }
    // The placeholder note is gone.
    expect(screen.queryByText(i18n.t("system.moreComing"))).toBeNull();
    expect(document.querySelector(".system-more-note")).toBeNull();
    // 高级 stands closed until asked: its rows are not in the list.
    const toggle = screen.getByTestId("system-advanced-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("system-section-config")).toBeNull();
    expect(screen.queryByTestId("system-section-console")).toBeNull();
    // The rest of the groups are still complete rows in the list, under their titles.
    expect(list).toBeTruthy();
    expect(screen.getByTestId("system-section-devices")).toBeTruthy();
    expect(screen.getByTestId("system-section-logs")).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByTestId("system-section-config"));
    await waitFor(() => {
      expect(window.location.search).toContain("section=config");
    });
  });

  it("in the selector column 常用 stands first, and 高级 opens by itself when one of its pages is open", async () => {
    window.history.replaceState(window.history.state, "", "/system?section=overview");
    await boot();
    const nav = screen.getByTestId("system-nav");
    // 常用 first: its entries come before the first group's title in document order.
    const quick = screen.getByTestId("system-quick-overview");
    const everydayRow = screen.getByTestId("system-section-bots");
    expect(
      quick.compareDocumentPosition(everydayRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(nav).toBeTruthy();
    // overview is open and is not one of 高级's: the fold stands closed.
    expect(screen.getByTestId("system-advanced-toggle").getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("opening a page under 高级 shows its fold open and its row marked", async () => {
    window.history.replaceState(window.history.state, "", "/system?section=config");
    await boot();
    expect(screen.getByTestId("system-advanced-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("system-section-config").getAttribute("aria-pressed")).toBe("true");
  });

  // R38 (spec §14.3): the list already stands beside the page there, so the middle column holds
  // something real from the first moment instead of the placeholder.
  it("arriving without a section opens the first one where the selector column stands", async () => {
    window.history.replaceState(window.history.state, "", "/system");
    await boot();
    await waitFor(() => {
      expect(window.location.search).toBe("?section=overview");
    });
    expect(screen.getByTestId("system-section-overview").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("system-section-list")).toBeNull();
  });
});

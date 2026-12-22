// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "../domain/types.ts";
import { ActivityPage } from "../features/activity/ActivityPage.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
import { InboxPage } from "../features/inbox/InboxPage.tsx";
import type { GatewayFrame } from "../gateway/frames.ts";
import { i18n } from "../i18n/index.ts";
import { useConnectionStore } from "../state/connectionStore.ts";
import { StoresProvider } from "../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../state/stores.ts";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../test-fixtures/fake-websocket.ts";
import { AppShell } from "./AppShell.tsx";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";

// Spec §14.2: below 960 px the details are drawers — the phone's is the bottom sheet, the
// narrow layout's the side page over the work column's right edge — and the pages open them
// from their own entries: a wall row picked on the 动态 page, a card's 详情 on 需要你. The
// 对话 tab's landing page below 600 px is the list itself (no cards, no filters).

let media: ReturnType<typeof installFakeLayoutMedia>;
let local: InstalledStorage;
let sockets: InstalledFakeWebSocket;
let stores: AppStores;

const HELLO = {
  type: "hello-ok" as const,
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

const T0 = Date.now() - 60_000;

const ev = (event: string, payload: Record<string, unknown>): GatewayFrame =>
  ({ type: "event", event, payload }) as GatewayFrame;

function seedRun() {
  stores.dispatch(
    ev("agent", {
      runId: "r1",
      stream: "lifecycle",
      sessionKey: "agent:main:main",
      ts: T0,
      data: { phase: "start", startedAt: T0 },
    }),
  );
  stores.dispatch(
    ev("agent", {
      runId: "r1",
      stream: "tool",
      sessionKey: "agent:main:main",
      ts: T0 + 100,
      data: { phase: "start", name: "exec", toolCallId: "c1", args: { command: "echo hi" } },
    }),
  );
}

function anItem(id: string): AttentionItem {
  return {
    id,
    kind: "run.error",
    status: "open",
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    detail: { error: "boom" },
  };
}

/** Boots the shell with a page of the test's choosing, at the URL already set. */
function bootWith(page: React.ReactNode, seed?: (stores: AppStores) => void) {
  seed?.(stores);
  return render(
    <StoresProvider value={stores}>
      <AppShell>{page}</AppShell>
    </StoresProvider>,
  );
}

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  window.history.replaceState(null, "", "/");
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
  act(() => {
    stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    useConnectionStore.getState().connected(HELLO);
  });
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  media.restore();
  local.restore();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("the phone's bottom drawer (spec §14.2)", () => {
  it("a picked wall row opens the details over the page, with the row named in the address", () => {
    media = installFakeLayoutMedia("phone");
    seedRun();
    // A row is the wall's; the plain 动态 address is the board since 2026-12-22.
    window.history.replaceState(null, "", "/activity?view=wall");
    bootWith(<ActivityPage />);
    fireEvent.click(screen.getAllByTestId("activity-row")[0]!);
    const sheet = screen.getByTestId("sheet");
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    expect(sheet.querySelector('[data-testid="inspector-activity"]')).toBeTruthy();
    expect(window.location.search).toContain("row=");
  });

  it("a card's 详情 names the item and opens the details", () => {
    media = installFakeLayoutMedia("phone");
    window.history.replaceState(null, "", "/inbox");
    bootWith(<InboxPage />, (s) => {
      act(() => {
        s.attention.setState({ loaded: true, items: [anItem("it:1")] });
      });
    });
    fireEvent.click(screen.getByTestId("attention-inspect"));
    expect(
      screen.getByTestId("sheet").querySelector('[data-testid="inspector-inbox"]'),
    ).toBeTruthy();
    expect(window.location.search).toContain("item=");
  });

  it("the landing page of the 对话 tab is the list itself: rows, no cards, no filters", () => {
    media = installFakeLayoutMedia("phone");
    bootWith(<HomePage />);
    expect(screen.getByTestId("conv-bots")).toBeTruthy();
    expect(screen.getByTestId("conv-bot-main")).toBeTruthy();
    expect(screen.queryByTestId("bot-cards")).toBeNull();
    expect(screen.queryByRole("group", { name: "Filter bots" })).toBeNull();
    // The ＋ that makes a room is in the page's header, where the filters used to be.
    expect(screen.getAllByTestId("conv-new-room").length).toBeGreaterThan(0);
  });
});

describe("the narrow layout's side drawer (spec §14.2)", () => {
  it("a card's 详情 opens the side page over the work column", () => {
    media = installFakeLayoutMedia("narrow");
    window.history.replaceState(null, "", "/inbox");
    bootWith(<InboxPage />, (s) => {
      act(() => {
        s.attention.setState({ loaded: true, items: [anItem("it:1")] });
      });
    });
    fireEvent.click(screen.getByTestId("attention-inspect"));
    const sheet = screen.getByTestId("detail-sheet");
    expect(sheet.querySelector('[data-testid="inspector-inbox"]')).toBeTruthy();
    fireEvent.click(screen.getByTestId("detail-sheet-close"));
    expect(screen.queryByTestId("detail-sheet")).toBeNull();
  });
});

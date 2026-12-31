// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asciiLogoGeometry, KAIJIBOT_ASCII } from "../components/ascii-logo.ts";
import { ActivityPage } from "../features/activity/ActivityPage.tsx";
import { InboxPage } from "../features/inbox/InboxPage.tsx";
import { SettingsPage } from "../features/settings/SettingsPage.tsx";
import { SystemPage } from "../features/system/SystemPage.tsx";
import { i18n } from "../i18n/index.ts";
import { useConnectionStore } from "../state/connectionStore.ts";
import { StoresProvider } from "../state/stores-context.tsx";
import { createAppStores } from "../state/stores.ts";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../test-fixtures/fake-websocket.ts";
import { AppShell } from "./AppShell.tsx";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";
import { appRouter } from "./router.ts";

// The shell itself: which navigation the layouts show, that a click navigates and that the back
// button is followed. Pages render their own components. The connection is configured the way
// bootstrapApp does it before the first render; the WebSocket is a fake, because the badge's
// first render opens one and a real socket here would reach the dev server (and jsdom's undici
// crashes dispatching its open event).

let media: ReturnType<typeof installFakeLayoutMedia>;
let local: InstalledStorage;
let sockets: InstalledFakeWebSocket;

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  window.history.replaceState(null, "", "/");
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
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

function boot(layout: "phone" | "narrow" | "medium" | "wide", seed?: Seed) {
  media = installFakeLayoutMedia(layout);
  // The badge count lives in the attention store; the shell renders inside the app's provider.
  const stores = createAppStores();
  seed?.(stores);
  return render(
    <StoresProvider value={stores}>
      <AppShell />
    </StoresProvider>,
  );
}

type Seed = (stores: ReturnType<typeof createAppStores>) => void;

/** Two bots and one room for the 对话 selector and the details column (spec §14.3). */
const seedConversations: Seed = (stores) => {
  stores.bots.getState().agentList({
    bots: [
      { id: "main", name: "main" },
      { id: "writer", name: "writer" },
    ],
    defaultId: "main",
  });
  stores.coordination.setState({
    rooms: [
      {
        id: "r1",
        name: "发布小组",
        memberAgentIds: ["main", "writer"],
        defaultAgentId: "main",
        sessionKeys: {},
        createdAtMs: 1,
        updatedAtMs: 1,
      },
    ],
  });
};

describe("AppShell", () => {
  it("a phone shows the four-tab bottom bar with labels and no side nav", () => {
    boot("phone");
    const bar = screen.getByRole("navigation", { name: "Main navigation" });
    expect(bar.className).toContain("tab-bar");
    const tabs = [...bar.querySelectorAll("a")].map((a) => a.getAttribute("data-nav"));
    expect(tabs).toEqual(["home", "inbox", "activity", "system"]);
    for (const label of ["Chats", "Needs you", "Activity", "System"]) {
      const tab = screen.getByRole("link", { name: label });
      expect(tab.querySelector(".nav-item__label")?.textContent).toBe(label);
    }
    expect(screen.queryByTestId("nav-inbox-badge")).toBeTruthy();
    expect(screen.getByTestId("app-main").querySelector("header.app-topbar")).toBeTruthy();
    expect(screen.getByTestId("connection-label")).toBeTruthy();
    // Settings has no tab of its own on the phone; the top bar carries the entry.
    expect(screen.getByTestId("topbar-settings")).toBeTruthy();
    expect(document.querySelector(".side-nav")).toBeNull();
  });

  it("on the phone, Tab walks the page the way it is drawn: the header, the page, then the tab bar", () => {
    // Keyboard walk 2026-12-23 at 390 px: after the skip link, Tab reached the four tabs of
    // the bottom bar before the page's own header buttons. The bar is drawn last; it is
    // reached last. (The wide layouts' nav is the left column and keeps coming first.)
    const zoneOf = (el: Element): string => {
      if (el.closest(".skip-link")) {
        return "skip";
      }
      if (el.closest(".tab-bar")) {
        return "bottom bar";
      }
      if (el.closest(".side-col")) {
        return "side nav";
      }
      if (el.closest(".app-topbar")) {
        return "top bar";
      }
      return "page";
    };
    const zones = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
        ),
      )
        .map(zoneOf)
        .filter((zone, index, all) => all[index - 1] !== zone);
    // The inbox with one notice to handle: the page has buttons of its own.
    const inbox = () => {
      const stores = createAppStores();
      stores.attention.setState({
        items: [
          {
            id: "run.error:r1",
            kind: "run.error",
            status: "open",
            createdAt: 1,
            updatedAt: 1,
            agentId: "main",
            detail: { kind: "run.error", errorMessage: "boom" },
          },
        ],
        loaded: true,
      });
      window.history.replaceState(null, "", "/inbox");
      return render(
        <StoresProvider value={stores}>
          <AppShell>{<InboxPage />}</AppShell>
        </StoresProvider>,
      );
    };

    media = installFakeLayoutMedia("phone");
    const phone = inbox();
    expect(zones()).toEqual(["skip", "top bar", "page", "bottom bar"]);
    phone.unmount();

    media.restore();
    media = installFakeLayoutMedia("medium");
    const medium = inbox();
    expect(zones()).toEqual(["skip", "side nav", "top bar", "page"]);
    medium.unmount();
  });

  it("600 px and up show the left nav bar with five items and a top bar", () => {
    boot("medium");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(nav.className).toContain("side-nav");
    const items = [...nav.querySelectorAll("a")].map((a) => a.getAttribute("data-nav"));
    expect(items).toEqual(["home", "inbox", "activity", "system", "settings"]);
    expect(document.querySelector("header.app-topbar")).toBeTruthy();
    expect(screen.getByTestId("connection-label")).toBeTruthy();
    expect(document.querySelector(".tab-bar")).toBeNull();
    expect(screen.queryByTestId("topbar-settings")).toBeNull();
  });

  it("the name stands in ASCII art where the old sidebar had it: whole in the nav, its first letter in the rail, small on the phone", () => {
    boot("medium");
    const name = screen.getByRole("img", { name: "KaijiBot" });
    expect(name.getAttribute("viewBox")).toBe(`0 0 ${asciiLogoGeometry(KAIJIBOT_ASCII).width} 6`);
    expect(name.closest(".side-nav__brand")).toBeTruthy();
    expect(screen.queryByText("KaijiBot")).toBeNull();

    cleanup();
    boot("narrow");
    const mark = screen.getByRole("img", { name: "KaijiBot" });
    expect(mark.getAttribute("viewBox")).toBe("0 0 4.8 6");
    expect(mark.closest(".side-col--rail .side-nav__brand")).toBeTruthy();

    cleanup();
    boot("phone");
    // The phone has no side nav; its top bar carries the name (until a conversation page does).
    expect(
      screen.getByRole("img", { name: "KaijiBot" }).closest(".app-topbar__brand"),
    ).toBeTruthy();
  });

  it("the page has one top heading and the window is named after the tab, on every layout", () => {
    // Accessibility scan 2026-12-23: no page had an h1 (only the placeholder did), and the
    // window was always 「KaijiBot」. (Pages that name themselves: the next test.)
    boot("medium");
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Chats",
    ]);
    expect(document.title).toBe("Chats · KaijiBot");
    fireEvent.click(screen.getByRole("link", { name: "Activity" }));
    expect(document.title).toBe("Activity · KaijiBot");
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Activity",
    ]);

    cleanup();
    window.history.replaceState(null, "", "/activity");
    media.restore();
    media = installFakeLayoutMedia("phone");
    // The phone's top bar shows no tab title. Until D3 (.goal/SPEC-needs-you-activity.md, the
    // operator's decision of 2026-12-30) the shell said it for screen readers only; now the
    // 动态 page names itself — 动态 with the date — and the shell's heading stays out. That
    // supersedes the assertion that the shell's heading was there (2026-12-23).
    render(
      <StoresProvider value={createAppStores()}>
        <AppShell>
          <ActivityPage />
        </AppShell>
      </StoresProvider>,
    );
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Activity");
    expect(heading.className).not.toContain("visually-hidden");
    expect(screen.getByTestId("activity-date")).toBeTruthy();
    expect(document.title).toBe("Activity · KaijiBot");
  });

  it("a page that carries its own heading is the only one: the shell's stays out", () => {
    // Accessibility scan 2026-12-23, live at 390 px: 需要你, 设置 and 系统 each read their name
    // twice on a heading walk — the shell's screen-reader heading and the page's own.
    // The 动态 page joined them with D3 (.goal/SPEC-needs-you-activity.md, 2026-12-30).
    const pages = [
      { url: "/inbox", title: "Needs you", page: <InboxPage /> },
      { url: "/activity", title: "Activity", page: <ActivityPage /> },
      { url: "/settings", title: "Settings", page: <SettingsPage /> },
      { url: "/system", title: "System", page: <SystemPage /> },
    ];
    for (const layout of ["phone", "narrow"] as const) {
      for (const { url, title, page } of pages) {
        media.restore();
        media = installFakeLayoutMedia(layout);
        window.history.replaceState(null, "", url);
        const view = render(
          <StoresProvider value={createAppStores()}>
            <AppShell>{page}</AppShell>
          </StoresProvider>,
        );
        const headings = screen.getAllByRole("heading", { level: 1 });
        expect(
          headings.map((heading) => heading.textContent),
          `${layout} ${url}`,
        ).toEqual([title]);
        expect(headings[0]!.className, `${layout} ${url}`).not.toContain("visually-hidden");
        expect(document.title, `${layout} ${url}`).toBe(`${title} · KaijiBot`);
        view.unmount();
      }
    }
    // From 960 px the topbar names the tab and the pages carry no heading: one again.
    for (const { url, title, page } of pages) {
      media.restore();
      media = installFakeLayoutMedia("medium");
      window.history.replaceState(null, "", url);
      const view = render(
        <StoresProvider value={createAppStores()}>
          <AppShell>{page}</AppShell>
        </StoresProvider>,
      );
      expect(
        screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent),
        `medium ${url}`,
      ).toEqual([title]);
      view.unmount();
    }
  });

  it("the window's name follows a language switch made after the page is up", async () => {
    // Seen live 2026-12-23: the page read 动态 and the window said 「Activity · KaijiBot」.
    boot("wide");
    expect(document.title).toBe("Chats · KaijiBot");
    await act(async () => {
      await i18n.setLocale("zh-CN");
    });
    expect(document.title).toBe("对话 · KaijiBot");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "对话",
    ]);
    await act(async () => {
      await i18n.setLocale("en");
    });
    expect(document.title).toBe("Chats · KaijiBot");
  });

  it("the phone's top-bar settings button navigates to settings", () => {
    boot("phone");
    fireEvent.click(screen.getByTestId("topbar-settings"));
    expect(window.location.pathname + window.location.search).toBe("/settings");
  });

  it("a tab click navigates, marks the tab, and the back button unmarks it", async () => {
    boot("phone");
    fireEvent.click(screen.getByRole("link", { name: "System" }));
    expect(window.location.pathname + window.location.search).toBe("/system");
    expect(screen.getByRole("link", { name: "System" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Chats" }).getAttribute("aria-current")).toBeNull();
    act(() => {
      window.history.back();
    });
    await vi.waitFor(() => {
      expect(screen.getByRole("link", { name: "Chats" }).getAttribute("aria-current")).toBe("page");
    });
    expect(window.location.pathname + window.location.search).toBe("/");
  });

  it("follows a route change made elsewhere (the deep link, a page's own navigate)", () => {
    boot("medium");
    expect(screen.getByRole("link", { name: "Chats" }).getAttribute("aria-current")).toBe("page");
    act(() => {
      appRouter.navigate("inbox");
    });
    expect(screen.getByRole("link", { name: "Needs you" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("follows the layout when the window is resized", () => {
    boot("phone");
    expect(document.querySelector("[data-layout=phone]")).toBeTruthy();
    act(() => {
      media.set("wide");
    });
    expect(document.querySelector("[data-layout=wide]")).toBeTruthy();
    expect(document.querySelector(".side-nav")).toBeTruthy();
    expect(document.querySelector(".tab-bar")).toBeNull();
  });

  it("the connection word follows the store (lost, then back)", () => {
    boot("medium");
    expect(screen.getByTestId("connection-label").textContent).toBe("Connecting");
    act(() => {
      useConnectionStore.getState().reconnecting({
        attempt: 1,
        delayMs: 4000,
        error: "disconnected (1006): gone",
        errorCode: null,
      });
    });
    expect(screen.getByTestId("connection-label").textContent).toBe("Connection lost");
    expect(screen.getByTestId("connection-retry-in").textContent).toBe("4s");
    act(() => {
      useConnectionStore.getState().connected({
        type: "hello-ok",
        protocol: 3,
        server: { version: "2026.12.17" },
        features: { methods: [], events: [] },
      });
    });
    expect(screen.getByTestId("connection-label").textContent).toBe("Connected");
    expect(screen.getByTestId("connection-version").textContent).toBe("v2026.12.17");
  });

  it("the header names the connection word: a long one makes a narrow bar give way", () => {
    // The stylesheet's container rules key on this attribute (topbar-layout.test.ts): the brand
    // and the back button's word stand down for a long word on a narrow bar.
    boot("phone");
    const word = () =>
      document.querySelector("header.app-topbar")?.getAttribute("data-connection-word");
    expect(word()).toBe("connecting");
    act(() => {
      useConnectionStore.getState().connected({
        type: "hello-ok",
        protocol: 3,
        server: { version: "2026.12.17" },
        features: { methods: [], events: [] },
      });
    });
    expect(word()).toBe("connected");
    act(() => {
      useConnectionStore.getState().reconnecting({
        attempt: 1,
        delayMs: 4000,
        error: null,
        errorCode: null,
      });
    });
    expect(word()).toBe("lost");
    act(() => {
      useConnectionStore.getState().authFailed({ error: "rejected", errorCode: null });
    });
    expect(word()).toBe("authFailed");
    // A shutdown notice outranks the socket's state, as the word shown does.
    act(() => {
      useConnectionStore.getState().connected({
        type: "hello-ok",
        protocol: 3,
        server: { version: "2026.12.17" },
        features: { methods: [], events: [] },
      });
      useConnectionStore
        .getState()
        .shutdownAnnounced({ reason: "restart", restartExpectedMs: 1000 });
    });
    expect(word()).toBe("restarting");
    expect(screen.getByTestId("connection-label").textContent).toBe("The gateway is restarting");
  });

  it("the words follow the locale", async () => {
    boot("phone");
    expect(screen.getByTestId("connection-label").textContent).toBe("Connecting");
    await act(async () => {
      await i18n.setLocale("zh-CN");
    });
    expect(screen.getByTestId("connection-label").textContent).toBe("连接中");
    expect(screen.getByRole("link", { name: "对话" })).toBeTruthy();
  });
});

// Spec §14: the four layouts, and what each column holds.
describe("AppShell columns (spec §14)", () => {
  it("600–959 is the icon rail: five tabs, no selector, no standing details column — the 「详情」 drawer covers the work instead", () => {
    boot("narrow", seedConversations);
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    const items = [...nav.querySelectorAll("a")].map((a) => a.getAttribute("data-nav"));
    expect(items).toEqual(["home", "inbox", "activity", "system", "settings"]);
    expect(document.querySelector(".side-col--rail")).toBeTruthy();
    expect(screen.queryByTestId("conv-nav")).toBeNull();
    expect(screen.queryByTestId("detail-rail")).toBeNull();
    expect(document.querySelector(".tab-bar")).toBeNull();
    // Spec §14.2: the narrow layout's details are a drawer over the work column's right edge —
    // the same side page the medium layout slides out, closed until the header asks for it.
    expect(screen.getByTestId("rail-toggle").getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("detail-sheet")).toBeNull();
    fireEvent.click(screen.getByTestId("rail-toggle"));
    expect(screen.getByTestId("detail-sheet")).toBeTruthy();
    expect(screen.getByTestId("inspector-overview")).toBeTruthy();
    // Not remembered: another tab opens with it closed again.
    expect(window.localStorage.getItem("kaijibot.control.panes.v1")).toBeNull();
    fireEvent.click(screen.getByTestId("detail-sheet-close"));
    expect(screen.queryByTestId("detail-sheet")).toBeNull();
  });

  it("the phone's details are the bottom sheet: 「详情」 opens it, its own close puts it away", () => {
    boot("phone");
    expect(screen.queryByTestId("detail-sheet")).toBeNull();
    expect(screen.getByTestId("rail-toggle").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByTestId("rail-toggle"));
    const sheet = screen.getByTestId("sheet");
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    expect(screen.getByTestId("sheet-overlay")).toBeTruthy();
    expect(screen.getByTestId("inspector-overview")).toBeTruthy();
    expect(screen.getByTestId("rail-toggle").getAttribute("aria-pressed")).toBe("true");
    // The sheet is a Radix dialog: its Esc is its own (and the shell's Esc handler stands down
    // while a dialog is open).
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("sheet")).toBeNull();
    expect(screen.getByTestId("rail-toggle").getAttribute("aria-pressed")).toBe("false");
  });

  it("960–1279 shows the 对话 selector under the tabs and no details column", () => {
    boot("medium", seedConversations);
    expect(screen.getByTestId("conv-nav")).toBeTruthy();
    expect(screen.getByTestId("conv-bot-main")).toBeTruthy();
    expect(screen.getByTestId("conv-room-r1")).toBeTruthy();
    expect(screen.queryByTestId("detail-rail")).toBeNull();
    expect(screen.queryByTestId("detail-sheet")).toBeNull();
    // R38: the header's 「详情」 opens the details as a sheet here (spec §14.2); until then the
    // medium layout had no switch at all.
    expect(screen.getByTestId("rail-toggle").getAttribute("aria-pressed")).toBe("false");
  });

  it("960–1279: 「详情」 slides the details over the work column; Esc or the sheet's close puts them away", () => {
    boot("medium", seedConversations);
    fireEvent.click(screen.getByTestId("rail-toggle"));
    expect(screen.getByTestId("detail-sheet")).toBeTruthy();
    expect(screen.getByTestId("inspector-overview")).toBeTruthy();
    expect(screen.getByTestId("rail-toggle").getAttribute("aria-pressed")).toBe("true");
    // Closed by default and not remembered: nothing is written to the pane preferences here.
    expect(window.localStorage.getItem("kaijibot.control.panes.v1")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("detail-sheet")).toBeNull();
    fireEvent.click(screen.getByTestId("rail-toggle"));
    fireEvent.click(screen.getByTestId("detail-sheet-close"));
    expect(screen.queryByTestId("detail-sheet")).toBeNull();
    // The work column keeps its width: there is still no details column beside it.
    expect(screen.queryByTestId("detail-rail")).toBeNull();
  });

  it("every tab's details come up in the medium sheet", () => {
    window.history.replaceState(null, "", "/system?section=console");
    boot("medium");
    fireEvent.click(screen.getByTestId("rail-toggle"));
    expect(screen.getByTestId("inspector-system").getAttribute("data-section")).toBe("console");
  });

  it("from 1280 the details column stands beside the work; its switch closes and opens it", () => {
    boot("wide", seedConversations);
    expect(screen.getByTestId("detail-rail")).toBeTruthy();
    expect(screen.getByTestId("inspector-overview")).toBeTruthy();
    expect(screen.getByTestId("rail-toggle").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("rail-toggle"));
    expect(screen.queryByTestId("detail-rail")).toBeNull();
    expect(screen.getByTestId("rail-toggle").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByTestId("rail-toggle"));
    expect(screen.getByTestId("detail-rail")).toBeTruthy();
  });

  it("a bot's conversation is the 对话 tab: the tab stays marked, its row is marked, the details column shows that bot", () => {
    window.history.replaceState(null, "", "/bot?id=main");
    boot("wide", seedConversations);
    expect(screen.getByRole("link", { name: "Chats" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("conv-bot-main").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("conv-bot-writer").getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("inspector-bot")).toBeTruthy();
  });

  it("a room is the 对话 tab too, and the details column lists its members", () => {
    window.history.replaceState(null, "", "/room?id=r1");
    boot("wide", seedConversations);
    expect(screen.getByRole("link", { name: "Chats" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("conv-room-r1").getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByTestId(/^inspector-member-/)).toHaveLength(2);
  });

  it("the selector's rows open what they name", () => {
    boot("medium", seedConversations);
    fireEvent.click(screen.getByTestId("conv-bot-writer"));
    expect(window.location.pathname + window.location.search).toBe("/bot?id=writer");
    fireEvent.click(screen.getByTestId("conv-room-r1"));
    expect(window.location.pathname + window.location.search).toBe("/room?id=r1");
  });

  it("on the phone and the narrow layout a conversation page offers a way back to the list", () => {
    window.history.replaceState(null, "", "/bot?id=main");
    boot("narrow", seedConversations);
    fireEvent.click(screen.getByTestId("topbar-back"));
    expect(window.location.pathname + window.location.search).toBe("/");
    expect(screen.queryByTestId("topbar-back")).toBeNull();
  });

  it("the phone's bot page has the same way back (a room page brings its own)", () => {
    window.history.replaceState(null, "", "/bot?id=writer");
    boot("phone", seedConversations);
    fireEvent.click(screen.getByTestId("topbar-back"));
    expect(window.location.pathname + window.location.search).toBe("/");
  });

  it("the room list is a page of its own on the narrow layout, with a way back; so is a room page", () => {
    window.history.replaceState(null, "", "/room");
    boot("narrow", seedConversations);
    fireEvent.click(screen.getByTestId("topbar-back"));
    expect(window.location.pathname + window.location.search).toBe("/");
    cleanup();
    window.history.replaceState(null, "", "/room?id=r1");
    boot("narrow", seedConversations);
    expect(screen.getByRole("link", { name: "Chats" }).getAttribute("aria-current")).toBe("page");
    // The room page's back is the top bar's too, and it names the list (the page's own header
    // used to carry a bare arrow — RoomPage.test.tsx).
    expect(screen.getByTestId("topbar-back").textContent).toBe("Rooms");
  });

  it("on the phone and the narrow layout a system section is a page over the list, and the top bar's back returns to it", async () => {
    // 2026-12-27, a phone in the Android shell: a section opened from the list had a way back
    // that read as a filter (「全部分区」), and nobody took it for 「back」.
    for (const layout of ["phone", "narrow"] as const) {
      media.restore();
      media = installFakeLayoutMedia(layout);
      window.history.replaceState(null, "", "/system");
      const view = render(
        <StoresProvider value={createAppStores()}>
          <AppShell>
            <SystemPage />
          </AppShell>
        </StoresProvider>,
      );
      expect(screen.getByTestId("system-section-list"), layout).toBeTruthy();
      expect(screen.queryByTestId("topbar-back"), layout).toBeNull();
      fireEvent.click(screen.getByTestId("system-section-devices"));
      expect(window.location.pathname + window.location.search).toBe("/system?section=devices");
      const back = screen.getByTestId("topbar-back");
      expect(back.textContent, layout).toBe("System");
      // One heading (the section's own) and one way back, where a conversation page has its own.
      expect(
        screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent),
        layout,
      ).toEqual(["Devices"]);
      fireEvent.click(back);
      // The entry beneath is popped: the popstate arrives in a later task.
      await waitFor(() =>
        expect(window.location.pathname + window.location.search).toBe("/system"),
      );
      expect(screen.getByTestId("system-section-list"), layout).toBeTruthy();
      expect(screen.queryByTestId("topbar-back"), layout).toBeNull();
      view.unmount();
    }
  });

  it("a section page scrolls with the page; only a conversation's timeline scrolls inside", () => {
    // The page rule and the scroll rule parted here: a section is a page for the history, but
    // its content is taller than the screen and has no scroll of its own.
    media.restore();
    media = installFakeLayoutMedia("phone");
    window.history.replaceState(null, "", "/system?section=devices");
    const section = render(
      <StoresProvider value={createAppStores()}>
        <AppShell>
          <SystemPage />
        </AppShell>
      </StoresProvider>,
    );
    expect(screen.getByTestId("app-main").getAttribute("data-scroll")).toBeNull();
    section.unmount();
    window.history.replaceState(null, "", "/bot?id=main");
    render(
      <StoresProvider value={createAppStores()}>
        <AppShell />
      </StoresProvider>,
    );
    expect(screen.getByTestId("app-main").getAttribute("data-scroll")).toBe("lock");
  });

  it("from the medium layout up a page inside its own tab has no back in the top bar — the lists stand beside it; one opened from another tab's screen does", async () => {
    for (const layout of ["medium", "wide"] as const) {
      media.restore();
      media = installFakeLayoutMedia(layout);
      window.history.replaceState(null, "", "/system?section=devices");
      const view = render(
        <StoresProvider value={createAppStores()}>
          <AppShell>
            <SystemPage />
          </AppShell>
        </StoresProvider>,
      );
      expect(screen.getByTestId("system-section-devices"), layout).toBeTruthy();
      expect(screen.queryByTestId("topbar-back"), layout).toBeNull();
      // The tab's name is still the page's one heading.
      expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
        "System",
      ]);
      view.unmount();
    }
    // A section opened over a conversation (the composer's model picker does that): back names
    // the tab it returns to, and returns to that conversation.
    media.restore();
    media = installFakeLayoutMedia("wide");
    window.history.replaceState(null, "", "/bot?id=main&session=agent%3Amain%3Amain");
    render(
      <StoresProvider value={createAppStores()}>
        <AppShell />
      </StoresProvider>,
    );
    act(() => {
      appRouter.navigate("system", { section: "models" });
    });
    expect(screen.getByTestId("topbar-back").textContent).toBe("Chats");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("System");
    fireEvent.click(screen.getByTestId("topbar-back"));
    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe(
        "/bot?id=main&session=agent%3Amain%3Amain",
      ),
    );
  });

  it("back returns to the screen the page opened from, and names it: a conversation opened from 「Needs you」", async () => {
    // The operator's rule (2026-12-27): back goes back to where the user came from, not to a
    // fixed parent — a conversation opened from the inbox returns there.
    media.restore();
    media = installFakeLayoutMedia("phone");
    window.history.replaceState(null, "", "/inbox");
    const view = render(
      <StoresProvider value={createAppStores()}>
        <AppShell />
      </StoresProvider>,
    );
    act(() => {
      appRouter.navigate("bot", { id: "main" });
    });
    expect(screen.getByTestId("topbar-back").textContent).toBe("Needs you");
    fireEvent.click(screen.getByTestId("topbar-back"));
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/inbox"));
    view.unmount();
  });

  it("in the launcher the top bar carries the button that leaves for the launcher's own front screen; a browser has none", () => {
    const bridge = (globalThis as { KaijiLauncher?: { showHome: () => void } }).KaijiLauncher;
    media.restore();
    media = installFakeLayoutMedia("phone");
    window.history.replaceState(null, "", "/");
    const view = render(
      <StoresProvider value={createAppStores()}>
        <AppShell />
      </StoresProvider>,
    );
    expect(screen.queryByTestId("topbar-home")).toBeNull();
    view.unmount();
    const showHome = vi.fn();
    (globalThis as { KaijiLauncher?: { showHome: () => void } }).KaijiLauncher = { showHome };
    try {
      for (const layout of ["phone", "wide"] as const) {
        media.restore();
        media = installFakeLayoutMedia(layout);
        const inLauncher = render(
          <StoresProvider value={createAppStores()}>
            <AppShell />
          </StoresProvider>,
        );
        const home = screen.getByTestId("topbar-home");
        expect(home.getAttribute("aria-label"), layout).toBe("Launcher home screen");
        expect(screen.getByTestId("app-topbar").getAttribute("data-launcher"), layout).toBe("true");
        fireEvent.click(home);
        inLauncher.unmount();
      }
      expect(showHome).toHaveBeenCalledTimes(2);
    } finally {
      (globalThis as { KaijiLauncher?: { showHome: () => void } }).KaijiLauncher = bridge;
    }
  });

  it("the host's back key closes what lies on top before it goes up a page", () => {
    // The Android launcher asks the page first (`window.kaijiBack()`): a sheet, a side page or a
    // menu that is open closes, and only a second press goes back a page (2026-12-27).
    media.restore();
    media = installFakeLayoutMedia("phone");
    window.history.replaceState(null, "", "/");
    const view = render(
      <StoresProvider value={createAppStores()}>
        <AppShell />
      </StoresProvider>,
    );
    const kaijiBack = () =>
      (window as unknown as { kaijiBack?: () => boolean }).kaijiBack?.() ?? null;
    expect(kaijiBack()).toBe(false);
    fireEvent.click(screen.getByTestId("rail-toggle"));
    expect(screen.getByTestId("sheet")).toBeTruthy();
    expect(window.location.pathname).toBe("/");
    act(() => {
      expect(kaijiBack()).toBe(true);
    });
    expect(screen.queryByTestId("sheet")).toBeNull();
    expect(kaijiBack()).toBe(false);
    view.unmount();
    // The medium layout's details are a side page of the shell's own, not a dialog.
    media.restore();
    media = installFakeLayoutMedia("medium");
    const medium = render(
      <StoresProvider value={createAppStores()}>
        <AppShell />
      </StoresProvider>,
    );
    fireEvent.click(screen.getByTestId("rail-toggle"));
    expect(screen.getByTestId("detail-sheet")).toBeTruthy();
    act(() => {
      expect(kaijiBack()).toBe(true);
    });
    expect(screen.queryByTestId("detail-sheet")).toBeNull();
    medium.unmount();
  });
});

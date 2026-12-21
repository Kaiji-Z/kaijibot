// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

function boot(layout: "phone" | "medium" | "wide") {
  media = installFakeLayoutMedia(layout);
  // The badge count lives in the attention store; the shell renders inside the app's provider.
  const stores = createAppStores();
  return render(
    <StoresProvider value={stores}>
      <AppShell />
    </StoresProvider>,
  );
}

describe("AppShell", () => {
  it("a phone shows the four-tab bottom bar with labels and no side nav", () => {
    boot("phone");
    const bar = screen.getByRole("navigation", { name: "Main navigation" });
    expect(bar.className).toContain("tab-bar");
    const tabs = [...bar.querySelectorAll("a")].map((a) => a.getAttribute("data-nav"));
    expect(tabs).toEqual(["home", "inbox", "activity", "system"]);
    for (const label of ["Home", "Needs you", "Activity", "System"]) {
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
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBeNull();
    act(() => {
      window.history.back();
    });
    await vi.waitFor(() => {
      expect(screen.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    });
    expect(window.location.pathname + window.location.search).toBe("/");
  });

  it("follows a route change made elsewhere (the deep link, a page's own navigate)", () => {
    boot("medium");
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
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

  it("the words follow the locale", async () => {
    boot("phone");
    expect(screen.getByTestId("connection-label").textContent).toBe("Connecting");
    await act(async () => {
      await i18n.setLocale("zh-CN");
    });
    expect(screen.getByTestId("connection-label").textContent).toBe("连接中");
    expect(screen.getByRole("link", { name: "首页" })).toBeTruthy();
  });
});

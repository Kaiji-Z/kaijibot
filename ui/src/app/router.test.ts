import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROUTES,
  appRouter,
  baseDir,
  buildRouteUrl,
  createRouter,
  historyModeFor,
  isRoute,
  resolveLocation,
  useRoute,
} from "./router.ts";

describe("baseDir", () => {
  it("the seven routes at the root base all resolve to /", () => {
    for (const route of ROUTES) {
      expect(baseDir(`/${route}`)).toBe("/");
    }
    expect(baseDir("/")).toBe("/");
  });

  it("under a base path the route is stripped and the base stays", () => {
    expect(baseDir("/panel/")).toBe("/panel/");
    expect(baseDir("/panel")).toBe("/");
    expect(baseDir("/panel/bot")).toBe("/panel/");
    expect(baseDir("/panel/settings/")).toBe("/panel/");
  });

  it("anything else is treated as a file inside its directory", () => {
    expect(baseDir("/a/b/c")).toBe("/a/b/");
    expect(baseDir("/deep/panel/")).toBe("/deep/panel/");
  });
});

describe("resolveLocation", () => {
  it("reads dir, route and params from the page address", () => {
    expect(resolveLocation("/", "")).toEqual({ dir: "/", route: "", params: {}, unknown: false });
    expect(resolveLocation("/bot", "?id=main&session=agent%3Amain%3Amain")).toEqual({
      dir: "/",
      route: "bot",
      params: { id: "main", session: "agent:main:main" },
      unknown: false,
    });
    expect(resolveLocation("/panel/bot", "?id=writer")).toEqual({
      dir: "/panel/",
      route: "bot",
      params: { id: "writer" },
      unknown: false,
    });
    expect(resolveLocation("/panel/", "")).toEqual({
      dir: "/panel/",
      route: "",
      params: {},
      unknown: false,
    });
    expect(resolveLocation("/room", "?id=r1")).toEqual({
      dir: "/",
      route: "room",
      params: { id: "r1" },
      unknown: false,
    });
    expect(resolveLocation("/system", "?section=console")).toEqual({
      dir: "/",
      route: "system",
      params: { section: "console" },
      unknown: false,
    });
  });

  it("every route has its own address under the root base and under a base path", () => {
    for (const route of ROUTES) {
      const expected = { route, params: { x: "1" }, unknown: false };
      expect(resolveLocation(`/${route}`, "?x=1")).toEqual({ dir: "/", ...expected });
      expect(resolveLocation(`/panel/${route}`, "?x=1")).toEqual({ dir: "/panel/", ...expected });
    }
  });

  it("an unknown last segment is the home page, flagged so that the shell can fix the address", () => {
    expect(resolveLocation("/nope", "")).toEqual({
      dir: "/",
      route: "",
      params: {},
      unknown: true,
    });
    expect(resolveLocation("/panel/nope", "")).toEqual({
      dir: "/panel/",
      route: "",
      params: {},
      unknown: true,
    });
    // The Launcher's seed page boots the app under this address (spec 2.6, contract 7).
    expect(resolveLocation("/__launcher_seed__", "")).toMatchObject({ dir: "/", unknown: true });
    expect(isRoute("nope")).toBe(false);
  });
});

describe("buildRouteUrl", () => {
  it("encodes colons in params and omits an empty query", () => {
    expect(buildRouteUrl("/", "bot", { id: "main", session: "agent:main:main" })).toBe(
      "/bot?id=main&session=agent%3Amain%3Amain",
    );
    expect(buildRouteUrl("/panel/", "bot", { id: "writer" })).toBe("/panel/bot?id=writer");
    expect(buildRouteUrl("/", "")).toBe("/");
    expect(buildRouteUrl("/panel/", "")).toBe("/panel/");
    expect(buildRouteUrl("/", "inbox", {})).toBe("/inbox");
  });
});

describe("createRouter", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("navigate pushes an address under the app's directory and tells the subscribers", () => {
    const router = createRouter(window);
    const seen: string[] = [];
    const unsubscribe = router.subscribe(() => seen.push(window.location.pathname));
    expect(router.location).toEqual({ dir: "/", route: "", params: {}, unknown: false });

    router.navigate("bot", { id: "main", session: "agent:main:main" });
    expect(window.location.pathname + window.location.search).toBe(
      "/bot?id=main&session=agent%3Amain%3Amain",
    );
    expect(router.location).toEqual({
      dir: "/",
      route: "bot",
      params: { id: "main", session: "agent:main:main" },
      unknown: false,
    });
    expect(seen).toEqual(["/bot"]);

    router.navigate("inbox", { item: "a1" }, { replace: true });
    expect(window.location.pathname + window.location.search).toBe("/inbox?item=a1");
    expect(seen).toEqual(["/bot", "/inbox"]);
    unsubscribe();
    router.navigate("system");
    expect(seen).toEqual(["/bot", "/inbox"]);
  });

  it("keeps the base directory, and replace does not add a history entry", () => {
    window.history.replaceState(null, "", "/panel/");
    const router = createRouter(window);
    const before = window.history.length;
    router.navigate("bot", { id: "writer" });
    expect(window.location.pathname + window.location.search).toBe("/panel/bot?id=writer");
    expect(router.location.dir).toBe("/panel/");
    router.navigate("", {}, { replace: true });
    expect(window.location.pathname + window.location.search).toBe("/panel/");
    expect(window.history.length).toBe(before + 1);
  });

  it("carries the rest of the fragment over, minus the one-shot deep-link parameters", () => {
    window.history.replaceState(null, "", "/#token=secret&session=agent%3Amain%3Amain&keep=1");
    const router = createRouter(window);
    router.navigate("settings");
    expect(window.location.hash).toBe("#keep=1");
    router.navigate("activity");
    expect(window.location.hash).toBe("#keep=1");
  });

  it("the same address gives the same object, a new address a new one", () => {
    const router = createRouter(window);
    const first = router.location;
    expect(router.location).toBe(first);
    router.navigate("bot", { id: "main" });
    expect(router.location).not.toBe(first);
  });

  it("follows the back button", async () => {
    const router = createRouter(window);
    router.navigate("inbox");
    router.navigate("settings");
    expect(router.location.route).toBe("settings");
    // jsdom performs the traversal in a later task.
    act(() => {
      window.history.back();
    });
    await vi.waitFor(() => expect(router.location.route).toBe("inbox"));
  });

  it("useRoute() re-renders on navigate and on popstate", async () => {
    const rendered = renderHook(() => useRoute());
    expect(rendered.result.current).toEqual({ dir: "/", route: "", params: {}, unknown: false });
    act(() => {
      appRouter.navigate("system", { section: "devices" });
    });
    expect(rendered.result.current).toEqual({
      dir: "/",
      route: "system",
      params: { section: "devices" },
      unknown: false,
    });
    act(() => {
      window.history.back();
    });
    await vi.waitFor(() => expect(rendered.result.current.route).toBe(""));
  });
});

// The Launcher's WebView: every tab the user tapped used to add a history entry, and the native
// back button went back one entry per press while the WebView could — the page had no way out
// (2026-12-25). Inside an Android app the app's front does not stack: a tab change replaces
// the address, a page that opens over the front is pushed, and going back up pops it.
describe("the shell's history (an Android app's WebView)", () => {
  const WEBVIEW_UA =
    "Mozilla/5.0 (Linux; Android 14; K Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36";
  const BROWSER_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
  const address = () => window.location.pathname + window.location.search;

  beforeEach(() => {
    // Pushing at the current entry drops what lies ahead of it (the earlier tests' back
    // traversals leave one), so `history.length` is a floor every push can be measured against.
    window.history.pushState(null, "", "/");
  });

  it("is chosen by the WebView's own user-agent token, and by nothing else", () => {
    expect(historyModeFor(WEBVIEW_UA)).toBe("shell");
    expect(historyModeFor(BROWSER_UA)).toBe("stack");
    expect(historyModeFor("")).toBe("stack");
  });

  it("a tab change replaces the address instead of stacking a history entry", () => {
    const router = createRouter(window, { history: "shell" });
    const before = window.history.length;
    const seen: string[] = [];
    router.subscribe(() => seen.push(router.location.route));
    router.navigate("inbox");
    router.navigate("system", { section: "devices" });
    router.navigate("settings");
    expect(address()).toBe("/settings");
    expect(seen).toEqual(["inbox", "system", "settings"]);
    expect(window.history.length).toBe(before);
  });

  it("a page that opens over the front is pushed, and going back up pops it", async () => {
    const router = createRouter(window, { history: "shell" });
    const before = window.history.length;
    router.navigate("bot", { id: "main", session: "agent:main:main" });
    expect(address()).toBe("/bot?id=main&session=agent%3Amain%3Amain");
    expect(window.history.length).toBe(before + 1);
    expect(window.history.state).toMatchObject({ kaijiPage: true });
    // The page's own back button: the pop comes back as a popstate, in a later task. A pop
    // never shortens the history; what it leaves is the page's entry ahead of the front.
    router.navigate("");
    await vi.waitFor(() => expect(address()).toBe("/"));
    expect(window.history.state).toBeNull();
    // The next page opened takes that entry's place: not one entry per conversation opened.
    router.navigate("bot", { id: "writer" });
    expect(window.history.length).toBe(before + 1);
  });

  it("a room is a page over the room list; back to the list pops it", async () => {
    const router = createRouter(window, { history: "shell" });
    const before = window.history.length;
    router.navigate("room");
    expect(window.history.length).toBe(before);
    router.navigate("room", { id: "r1" });
    expect(address()).toBe("/room?id=r1");
    expect(window.history.length).toBe(before + 1);
    router.navigate("room");
    await vi.waitFor(() => expect(address()).toBe("/room"));
    expect(window.history.state).toBeNull();
    router.navigate("room", { id: "r2" });
    expect(address()).toBe("/room?id=r2");
    expect(window.history.length).toBe(before + 1);
  });

  it("another conversation opened inside a page takes the page's place", () => {
    // The history is one entry per level: switching conversations inside the page must not
    // leave one entry each, or system back would retrace every conversation the user visited.
    const router = createRouter(window, { history: "shell" });
    const before = window.history.length;
    router.navigate("bot", { id: "main", session: "a1" });
    router.navigate("bot", { id: "main", session: "a2" });
    router.navigate("bot", { id: "writer", session: "b1" });
    router.navigate("room", { id: "r1" });
    expect(address()).toBe("/room?id=r1");
    expect(window.history.length).toBe(before + 1);
    expect(window.history.state).toMatchObject({ kaijiPage: true, kaijiFrom: "/" });
  });

  it("a conversation landed on directly never grows a stack under itself", () => {
    // A notification's deep link is the history's only entry: every conversation switched to
    // from there has to stay on it, or going up would land on the conversation before.
    window.history.replaceState(null, "", "/bot?id=main&session=deep-linked");
    const router = createRouter(window, { history: "shell" });
    const before = window.history.length;
    router.navigate("bot", { id: "main", session: "next" });
    expect(address()).toBe("/bot?id=main&session=next");
    expect(window.history.length).toBe(before);
    expect(window.history.state).toBeNull();
  });

  it("the home arrow of a conversation opened from the inbox takes the page's place", () => {
    // The entry beneath is the inbox, not the home page: there is nothing to pop to, and the
    // page's entry must stop counting as a page once it shows the front.
    const router = createRouter(window, { history: "shell" });
    router.navigate("inbox");
    const before = window.history.length;
    router.navigate("bot", { id: "main" });
    expect(window.history.state).toMatchObject({ kaijiPage: true, kaijiFrom: "/inbox" });
    router.navigate("");
    expect(router.location.route).toBe("");
    expect(address()).toBe("/");
    expect(window.history.length).toBe(before + 1);
    expect(window.history.state).toBeNull();
  });

  it("a page's entry keeps its own state beneath the marker", () => {
    window.history.replaceState({ scroll: 40 }, "", "/");
    const router = createRouter(window, { history: "shell" });
    router.navigate("bot", { id: "main" });
    expect(window.history.state).toMatchObject({ kaijiPage: true, scroll: 40 });
    router.navigate("inbox");
    expect(window.history.state).toEqual({ scroll: 40 });
  });

  it("a page landed on directly (a notification's deep link) has nothing to pop: going up replaces", () => {
    window.history.replaceState(null, "", "/bot?id=main&session=agent%3Amain%3Amain");
    const router = createRouter(window, { history: "shell" });
    const before = window.history.length;
    router.navigate("");
    expect(router.location.route).toBe("");
    expect(address()).toBe("/");
    expect(window.history.length).toBe(before);
  });

  it("an explicit replace is kept", () => {
    const router = createRouter(window, { history: "shell" });
    const before = window.history.length;
    router.navigate("bot", { id: "main" }, { replace: true });
    router.navigate("bot", { id: "writer" }, { replace: true });
    expect(address()).toBe("/bot?id=writer");
    expect(window.history.length).toBe(before);
  });

  it("in a browser the tabs still stack, and back retraces them", () => {
    const router = createRouter(window);
    const before = window.history.length;
    router.navigate("inbox");
    router.navigate("system");
    expect(window.history.length).toBe(before + 2);
    expect(window.history.state).toBeNull();
  });
});

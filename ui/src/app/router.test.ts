import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROUTES,
  appRouter,
  baseDir,
  buildRouteUrl,
  createRouter,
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

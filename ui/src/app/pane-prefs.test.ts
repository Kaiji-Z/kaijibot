import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";

// The widths of the two side columns and the details column's state, remembered per browser
// (spec §14.2). The store keeps what storage held the first time it was asked, so every test
// loads a copy of its own.

const KEY = "kaijibot.control.panes.v1";

let local: InstalledStorage;

beforeEach(() => {
  local = installFakeStorage("localStorage");
  vi.resetModules();
});

afterEach(() => {
  local.restore();
  vi.restoreAllMocks();
});

type Module = typeof import("./pane-prefs.ts");

function load(): Promise<Module> {
  return import("./pane-prefs.ts");
}

describe("clampPane", () => {
  it("keeps each column inside its own range and rounds to whole pixels", async () => {
    const { clampPane } = await load();
    expect(clampPane("left", 100)).toBe(240);
    expect(clampPane("left", 300.6)).toBe(301);
    expect(clampPane("left", 900)).toBe(360);
    expect(clampPane("right", 100)).toBe(280);
    expect(clampPane("right", 400)).toBe(400);
    expect(clampPane("right", 900)).toBe(440);
  });
});

describe("parsePanePrefs", () => {
  it("nothing stored, broken JSON or something other than an object is an empty record", async () => {
    const { parsePanePrefs } = await load();
    expect(parsePanePrefs(null)).toEqual({});
    expect(parsePanePrefs("")).toEqual({});
    expect(parsePanePrefs("{not json")).toEqual({});
    expect(parsePanePrefs("[300]")).toEqual({});
    expect(parsePanePrefs('"left=300"')).toEqual({});
  });

  it("keeps what is usable, clamps the widths and leaves the rest out", async () => {
    const { parsePanePrefs } = await load();
    expect(
      parsePanePrefs(
        JSON.stringify({
          left: 310,
          right: 10,
          rail: { home: false, inbox: "yes", system: true },
        }),
      ),
    ).toEqual({ left: 310, right: 280, rail: { home: false, system: true } });
    expect(parsePanePrefs(JSON.stringify({ left: "310", right: null }))).toEqual({});
    expect(parsePanePrefs(JSON.stringify({ rail: {} }))).toEqual({});
    expect(parsePanePrefs(JSON.stringify({ rail: { home: "open" } }))).toEqual({});
  });
});

describe("panePrefsStore", () => {
  it("starts from what storage holds and writes every change back", async () => {
    local.storage.setItem(KEY, JSON.stringify({ left: 300 }));
    const { panePrefsStore } = await load();
    expect(panePrefsStore.get()).toEqual({ left: 300 });
    panePrefsStore.setWidth("right", 350);
    panePrefsStore.setRail("home", false);
    expect(panePrefsStore.get()).toEqual({ left: 300, right: 350, rail: { home: false } });
    expect(JSON.parse(local.storage.getItem(KEY) ?? "null")).toEqual({
      left: 300,
      right: 350,
      rail: { home: false },
    });
    panePrefsStore.reset();
    expect(panePrefsStore.get()).toEqual({});
    expect(local.storage.getItem(KEY)).toBe("{}");
  });

  it("writes a width back clamped, and keeps one column when the other moves", async () => {
    const { panePrefsStore } = await load();
    panePrefsStore.setWidth("left", 5000);
    expect(panePrefsStore.get()).toEqual({ left: 360 });
    panePrefsStore.setWidth("right", 300);
    expect(panePrefsStore.get()).toEqual({ left: 360, right: 300 });
    panePrefsStore.setRail("inbox", true);
    panePrefsStore.setRail("system", false);
    expect(panePrefsStore.get()).toEqual({
      left: 360,
      right: 300,
      rail: { inbox: true, system: false },
    });
  });

  it("reads what another change put into storage only before the first read", async () => {
    const { panePrefsStore } = await load();
    expect(panePrefsStore.get()).toEqual({});
    local.storage.setItem(KEY, JSON.stringify({ left: 300 }));
    // The store is the one writer; storage is read once.
    expect(panePrefsStore.get()).toEqual({});
  });

  it("tells its listeners about each change, and stops when they unsubscribe", async () => {
    const { panePrefsStore } = await load();
    const heard: number[] = [];
    const stopFirst = panePrefsStore.subscribe(() => {
      heard.push(1);
    });
    panePrefsStore.subscribe(() => {
      heard.push(2);
    });
    panePrefsStore.setWidth("left", 320);
    expect(heard).toEqual([1, 2]);
    stopFirst();
    panePrefsStore.setRail("home", false);
    expect(heard).toEqual([1, 2, 2]);
  });

  it("keeps a width for this page when storage refuses to hold it", async () => {
    const { panePrefsStore } = await load();
    const blocked = vi.spyOn(local.storage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(() => panePrefsStore.setWidth("left", 300)).not.toThrow();
    expect(panePrefsStore.get()).toEqual({ left: 300 });
    blocked.mockRestore();
  });

  it("reads storage that cannot be reached as nothing stored", async () => {
    const blocked = vi.spyOn(local.storage, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    local.storage.setItem(KEY, JSON.stringify({ left: 300 }));
    const { panePrefsStore } = await load();
    expect(panePrefsStore.get()).toEqual({});
    blocked.mockRestore();
  });

  it("usePanePrefs follows the store", async () => {
    const { panePrefsStore, usePanePrefs } = await load();
    const rendered = renderHook(() => usePanePrefs());
    expect(rendered.result.current).toEqual({});
    act(() => {
      panePrefsStore.setWidth("left", 300);
    });
    expect(rendered.result.current).toEqual({ left: 300 });
    act(() => {
      panePrefsStore.setRail("home", false);
    });
    expect(rendered.result.current).toEqual({ left: 300, rail: { home: false } });
    rendered.unmount();
  });
});

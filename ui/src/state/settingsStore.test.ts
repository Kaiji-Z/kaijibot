import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  SETTINGS_KEY,
  applyThemeToDocument,
  browserSettingsStore,
  createSettingsStore,
  readPersistedSettings,
  settingsWriteKeys,
  writePersistedSettings,
} from "./settingsStore.ts";

// The theme has to survive the way the old UI stored it (spec 9.9): the same key, the same
// shape, so that a user's choice carries over to the new app and back.

let local: InstalledStorage;
const root = document.documentElement;

beforeEach(() => {
  local = installFakeStorage("localStorage");
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete root.dataset.theme;
  delete root.dataset.themeMode;
  root.style.removeProperty("color-scheme");
  local.restore();
});

describe("readPersistedSettings", () => {
  it("reads what the old UI wrote under the shared key", () => {
    local.storage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ theme: "rice-paper", themeMode: "light", chatFocusMode: false }),
    );
    expect(readPersistedSettings(local.storage, "ws://h/ws")).toEqual({
      theme: "rice-paper",
      themeMode: "light",
      chatFocusMode: false,
    });
  });

  it("prefers the entry of this gateway's scope, then `default`, and returns nothing when empty", () => {
    local.storage.setItem(SETTINGS_KEY, JSON.stringify({ theme: "glaze" }));
    local.storage.setItem(
      "kaijibot.control.settings.v1:default",
      JSON.stringify({ theme: "ink-jade" }),
    );
    const scope = "ws://h/ws";
    expect(readPersistedSettings(local.storage, "other").theme).toBe("ink-jade");
    local.storage.setItem(
      `kaijibot.control.settings.v1:${scope}`,
      JSON.stringify({ theme: "glaze" }),
    );
    expect(readPersistedSettings(local.storage, scope).theme).toBe("glaze");
    expect(readPersistedSettings(local.storage, "none").theme).toBe("ink-jade");
    local.storage.clear();
    expect(readPersistedSettings(local.storage, scope)).toEqual({});
  });

  it("survives broken JSON and a missing storage", () => {
    local.storage.setItem(SETTINGS_KEY, "{not json");
    expect(readPersistedSettings(local.storage, "ws://h/ws")).toEqual({});
    expect(readPersistedSettings(null, "ws://h/ws")).toEqual({});
  });
});

describe("writePersistedSettings", () => {
  it("writes the shared key and the scoped one, keeping the fields of the old UI", () => {
    local.storage.setItem(SETTINGS_KEY, JSON.stringify({ chatFocusMode: false, borderRadius: 25 }));
    writePersistedSettings(local.storage, "ws://h/ws", { theme: "glaze", themeMode: "dark" });
    const expected = JSON.stringify({
      chatFocusMode: false,
      borderRadius: 25,
      theme: "glaze",
      themeMode: "dark",
    });
    expect(local.storage.getItem(SETTINGS_KEY)).toBe(expected);
    expect(local.storage.getItem("kaijibot.control.settings.v1:ws://h/ws")).toBe(expected);
  });

  it("does not throw when the storage is missing or full", () => {
    expect(() => writePersistedSettings(null, "ws://h/ws", { theme: "glaze" })).not.toThrow();
    const full = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    } as unknown as Storage;
    expect(() => writePersistedSettings(full, "ws://h/ws", { theme: "glaze" })).not.toThrow();
  });

  it("settingsWriteKeys names the two keys of a scope", () => {
    expect(settingsWriteKeys("ws://h/ws")).toEqual([
      "kaijibot.control.settings.v1:ws://h/ws",
      SETTINGS_KEY,
    ]);
  });
});

describe("createSettingsStore", () => {
  it("starts from the stored theme, maps old names, and defaults to ink-jade in system mode", () => {
    local.storage.setItem(SETTINGS_KEY, JSON.stringify({ theme: "claw", themeMode: "nope" }));
    const legacy = createSettingsStore({
      read: () => ({ theme: "light", themeMode: "nope" }),
      write: () => {},
    });
    expect(legacy.getState()).toMatchObject({ theme: "rice-paper", themeMode: "system" });
    local.storage.setItem(SETTINGS_KEY, JSON.stringify({ theme: "claw" }));
    const fresh = createSettingsStore({
      read: () => ({ theme: "claw", themeMode: "dark" }),
      write: () => {},
    });
    expect(fresh.getState()).toMatchObject({ theme: "ink-jade", themeMode: "dark" });
  });

  it("persists and applies on every change, and applies the starting value once", () => {
    const applied: [string, string][] = [];
    const written: unknown[] = [];
    const store = createSettingsStore({
      read: () => ({ theme: "ink-jade", themeMode: "system" }),
      write: (patch) => written.push(patch),
      apply: (theme, mode) => applied.push([theme, mode]),
    });
    expect(applied).toEqual([["ink-jade", "system"]]);
    store.getState().setTheme("rice-paper");
    store.getState().setThemeMode("light");
    expect(store.getState()).toMatchObject({ theme: "rice-paper", themeMode: "light" });
    expect(applied).toEqual([
      ["ink-jade", "system"],
      ["rice-paper", "system"],
      ["rice-paper", "light"],
    ]);
    expect(written).toEqual([
      {
        theme: "rice-paper",
        themeMode: "system",
        notifyEnabled: true,
        notifyMustHandle: true,
        notifyReminders: true,
      },
      {
        theme: "rice-paper",
        themeMode: "light",
        notifyEnabled: true,
        notifyMustHandle: true,
        notifyReminders: true,
      },
    ]);
  });

  it("the browser store is wired to the page: data-theme on <html>, the shared key in storage", () => {
    browserSettingsStore.getState().setTheme("glaze");
    browserSettingsStore.getState().setThemeMode("dark");
    expect(root.dataset.theme).toBe("glaze");
    expect(root.dataset.themeMode).toBe("dark");
    expect(root.style.colorScheme).toBe("dark");
    expect(JSON.parse(local.storage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject({
      theme: "glaze",
      themeMode: "dark",
    });
    browserSettingsStore.getState().setTheme("ink-jade");
    browserSettingsStore.getState().setThemeMode("system");
  });

  it("the text size is written on its own and applied once at start and on every change", () => {
    const written: unknown[] = [];
    const applied: string[] = [];
    const store = createSettingsStore({
      read: () => ({ textSize: "large", theme: "ink-jade" }),
      write: (patch) => written.push(patch),
      applyTextSize: (size) => applied.push(size),
    });
    expect(store.getState().textSize).toBe("large");
    expect(applied).toEqual(["large"]);
    store.getState().setTextSize("small");
    expect(store.getState().textSize).toBe("small");
    // Its own write: the patch the old app shares stays untouched.
    expect(written).toEqual([{ textSize: "small" }]);
    expect(applied).toEqual(["large", "small"]);
    // Anything else is the default.
    expect(
      createSettingsStore({ read: () => ({ textSize: "huge" }), write: () => {} }).getState()
        .textSize,
    ).toBe("medium");
  });

  it("the browser store puts the text size on <html> as the root font size", () => {
    browserSettingsStore.getState().setTextSize("large");
    expect(root.style.getPropertyValue("--text-base")).toBe("18px");
    browserSettingsStore.getState().setTextSize("medium");
    expect(root.style.getPropertyValue("--text-base")).toBe("17px");
    expect(JSON.parse(local.storage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject({
      textSize: "medium",
    });
  });
});

describe("applyThemeToDocument", () => {
  it("sets the theme, the mode and the color scheme; system mode follows the OS", () => {
    applyThemeToDocument(root, "ink-jade", "light");
    expect(root.dataset.theme).toBe("ink-jade");
    expect(root.dataset.themeMode).toBe("light");
    expect(root.style.colorScheme).toBe("light");
    let prefersLight = false;
    const media = vi.fn(() => ({ matches: prefersLight }) as unknown as MediaQueryList);
    vi.stubGlobal("matchMedia", media);
    applyThemeToDocument(root, "rice-paper", "system");
    expect(root.dataset.themeMode).toBe("dark");
    prefersLight = true;
    applyThemeToDocument(root, "rice-paper", "system");
    expect(root.dataset.themeMode).toBe("light");
  });
});

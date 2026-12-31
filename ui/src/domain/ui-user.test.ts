import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  clearStoredUiUser,
  mainSessionKeyFor,
  namedUserIdOf,
  readStoredUiUser,
  saveStoredUiUser,
  UI_USER_STORAGE_KEY,
} from "./ui-user.ts";

// U3 (.goal/SPEC-needs-you-activity.md §3): who is using the Control UI. The legacy operator
// keeps `agent:<bot>:main`; a named user's own conversation is `agent:<bot>:ui:<id>` and the
// name picked at the entrance is remembered in localStorage.

let local: InstalledStorage;
beforeEach(() => {
  local = installFakeStorage("localStorage");
});
afterEach(() => {
  local.restore();
});

describe("namedUserIdOf and mainSessionKeyFor", () => {
  it("the legacy operator and no user keep agent:<bot>:main", () => {
    const legacy = { id: "operator", name: "Operator", legacy: true };
    expect(namedUserIdOf(legacy)).toBeNull();
    expect(namedUserIdOf({ id: "operator", name: "我", legacy: true })).toBeNull();
    expect(namedUserIdOf(null)).toBeNull();
    expect(namedUserIdOf(undefined)).toBeNull();
    expect(mainSessionKeyFor("main", legacy)).toBe("agent:main:main");
    expect(mainSessionKeyFor("main", null)).toBe("agent:main:main");
  });

  it("a named user's own conversation is agent:<bot>:ui:<id>", () => {
    const kaiji = { id: "kaiji", name: "Kaiji" };
    expect(namedUserIdOf(kaiji)).toBe("kaiji");
    expect(mainSessionKeyFor("main", kaiji)).toBe("agent:main:ui:kaiji");
    expect(mainSessionKeyFor("writer", kaiji)).toBe("agent:writer:ui:kaiji");
  });
});

describe("the remembered choice", () => {
  it("saves, reads and clears the chosen user id", () => {
    expect(readStoredUiUser()).toBeNull();
    saveStoredUiUser("kaiji");
    expect(window.localStorage.getItem(UI_USER_STORAGE_KEY)).toBe("kaiji");
    expect(readStoredUiUser()).toBe("kaiji");
    expect(clearStoredUiUser()).toBe(true);
    expect(readStoredUiUser()).toBeNull();
    expect(clearStoredUiUser()).toBe(false);
  });
});

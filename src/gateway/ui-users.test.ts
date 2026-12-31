import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUiUsersStore, isMultiUserEnabled, userIdForName } from "./ui-users.js";

// U1 (.goal/SPEC-needs-you-activity.md §3): the Control UI multi-user switch and the user
// registry. The registry starts with the legacy operator identity — its data is the operator's
// existing files — and gains new users under the slug of the name the user chose. The file is
// written only on the first change, so an install that has only the legacy identity has no
// users.json and behaves as before.

let dir: string;
let filePath: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "kaijibot-ui-users-"));
  filePath = path.join(dir, "users.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const LEGACY = { id: "operator", name: "Operator", legacy: true };

describe("the multi-user switch", () => {
  it("is on unless gateway.controlUi.multiUser is false", () => {
    expect(isMultiUserEnabled({})).toBe(true);
    expect(isMultiUserEnabled({ gateway: {} })).toBe(true);
    expect(isMultiUserEnabled({ gateway: { controlUi: {} } })).toBe(true);
    expect(isMultiUserEnabled({ gateway: { controlUi: { multiUser: true } } })).toBe(true);
    expect(isMultiUserEnabled({ gateway: { controlUi: { multiUser: false } } })).toBe(false);
  });
});

describe("userIdForName", () => {
  it("is the lowercase slug of the name: letters and digits stay, spaces and punctuation fold to -", () => {
    expect(userIdForName("Kaiji")).toBe("kaiji");
    expect(userIdForName("  Kaiji Zhang ")).toBe("kaiji-zhang");
    expect(userIdForName("小明 123")).toBe("小明-123");
    expect(userIdForName("凯继")).toBe("凯继");
    expect(userIdForName("A/B:C")).toBe("a-b-c");
    expect(userIdForName("!!!")).toBe("");
  });
});

describe("the user registry", () => {
  it("starts with the legacy operator alone and writes nothing until the first change", async () => {
    const store = createUiUsersStore({ filePath });
    expect(await store.list()).toEqual([LEGACY]);
    expect(existsSync(filePath)).toBe(false);
  });

  it("creates a user under the slug of the name, persists the registry, and another store reads it back", async () => {
    const store = createUiUsersStore({ filePath });
    const created = await store.create("Kaiji");
    expect(created).toEqual({
      ok: true,
      user: { id: "kaiji", name: "Kaiji" },
      users: [LEGACY, { id: "kaiji", name: "Kaiji" }],
    });
    expect(existsSync(filePath)).toBe(true);
    const saved = JSON.parse(readFileSync(filePath, "utf8")) as { users: Array<{ id: string }> };
    expect(saved.users.map((user) => user.id)).toEqual(["operator", "kaiji"]);
    const again = createUiUsersStore({ filePath });
    expect(await again.list()).toEqual([LEGACY, { id: "kaiji", name: "Kaiji" }]);
  });

  it("refuses a second user whose slug or name is taken — the legacy name and slug included", async () => {
    const store = createUiUsersStore({ filePath });
    await store.create("Kaiji");
    expect(await store.create("kaiji")).toMatchObject({ ok: false, code: "NAME_TAKEN" });
    expect(await store.create("Kaiji")).toMatchObject({ ok: false, code: "NAME_TAKEN" });
    expect(await store.create("Operator")).toMatchObject({ ok: false, code: "NAME_TAKEN" });
    expect(await store.create("operator")).toMatchObject({ ok: false, code: "NAME_TAKEN" });
    expect(await store.list()).toEqual([LEGACY, { id: "kaiji", name: "Kaiji" }]);
  });

  // U5 (.goal/SPEC-needs-you-activity.md §3): a slug that is a session-key keyword would break
  // identity resolution — `agent:<bot>:ui:main` reads as the operator's main session,
  // `:topic`/`:thread` as a thread scope, `:heartbeat` as a heartbeat session — so the registry
  // refuses such a name at creation.
  it("refuses names whose slug is a session-key keyword", async () => {
    const store = createUiUsersStore({ filePath });
    for (const name of ["Main", "topic", "Thread", "heartbeat"]) {
      expect(await store.create(name)).toMatchObject({ ok: false, code: "INVALID_NAME" });
    }
    expect(await store.list()).toEqual([LEGACY]);
    expect(existsSync(filePath)).toBe(false);
    // A name whose slug merely starts with a keyword is fine.
    expect(await store.create("Main 2")).toMatchObject({
      ok: true,
      user: { id: "main-2", name: "Main 2" },
    });
  });

  it("refuses a name with nothing a slug can keep, and a name over 40 characters", async () => {
    const store = createUiUsersStore({ filePath });
    expect(await store.create("   ")).toMatchObject({ ok: false, code: "INVALID_NAME" });
    expect(await store.create("!!!")).toMatchObject({ ok: false, code: "INVALID_NAME" });
    expect(await store.create("x".repeat(41))).toMatchObject({ ok: false, code: "INVALID_NAME" });
    expect(existsSync(filePath)).toBe(false);
    // The name itself is kept (trimmed, inner runs of spaces folded to one).
    expect(await store.create("  凯继   小明  ")).toMatchObject({
      ok: true,
      user: { id: "凯继-小明", name: "凯继 小明" },
    });
  });

  it("renames any entry — the legacy operator too — keeping its id", async () => {
    const store = createUiUsersStore({ filePath });
    await store.create("kaiji");
    const renamed = await store.rename("operator", "我");
    expect(renamed).toMatchObject({ ok: true, user: { id: "operator", name: "我", legacy: true } });
    expect(await store.list()).toEqual([
      { id: "operator", name: "我", legacy: true },
      { id: "kaiji", name: "kaiji" },
    ]);
    expect(await store.rename("kaiji", "我")).toMatchObject({ ok: false, code: "NAME_TAKEN" });
    expect(await store.rename("nobody", "x")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(await store.rename("kaiji", "!!!")).toMatchObject({ ok: false, code: "INVALID_NAME" });
  });

  it("removes a new user but not the legacy operator, and leaves the user's data files alone", async () => {
    const store = createUiUsersStore({ filePath });
    await store.create("kaiji");
    const personaDir = path.join(dir, "cognitive", "persona", "main");
    mkdirSync(personaDir, { recursive: true });
    const personaFile = path.join(personaDir, "kaiji.json");
    writeFileSync(personaFile, "{}");
    expect(await store.remove("operator")).toMatchObject({ ok: false, code: "LEGACY_REMOVAL" });
    expect(await store.remove("kaiji")).toMatchObject({ ok: true, users: [LEGACY] });
    expect(existsSync(personaFile)).toBe(true);
    expect(await store.remove("kaiji")).toMatchObject({ ok: false, code: "NOT_FOUND" });
    // The same name again takes the same id, so the data file is the same file.
    expect(await store.create("Kaiji")).toMatchObject({
      ok: true,
      user: { id: "kaiji", name: "Kaiji" },
    });
    expect(existsSync(personaFile)).toBe(true);
  });

  it("serializes concurrent changes: two creates at once do not lose one", async () => {
    const store = createUiUsersStore({ filePath });
    const [a, b] = await Promise.all([store.create("a"), store.create("b")]);
    expect(a.ok && b.ok).toBe(true);
    expect((await store.list()).map((user) => user.id)).toEqual(["operator", "a", "b"]);
  });

  it("falls back to the legacy identity when the file is unreadable, and rewrites it on the next change", async () => {
    writeFileSync(filePath, "{ not json");
    const store = createUiUsersStore({ filePath });
    expect(await store.list()).toEqual([LEGACY]);
    expect(await store.create("kaiji")).toMatchObject({ ok: true });
    const saved = JSON.parse(readFileSync(filePath, "utf8")) as { users: Array<{ id: string }> };
    expect(saved.users.map((user) => user.id)).toEqual(["operator", "kaiji"]);
  });
});

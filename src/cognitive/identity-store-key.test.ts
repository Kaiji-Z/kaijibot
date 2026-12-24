import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CorrectionStore } from "./correction/store.js";
import { resolveCognitiveUserId } from "./identity.js";
import { PersonaStore } from "./persona/store.js";

// Why every cognitive lookup has to go through resolveCognitiveUserId: the stores key files by
// the id exactly as given, and every write path stores under the resolved (lowercased) id.
let configDir = "";

beforeEach(() => {
  configDir = mkdtempSync(path.join(os.tmpdir(), "cognitive-store-key-"));
});

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

// WeChat user ids look like this; Feishu open_ids are lowercase and never hit the problem.
const senderId = "WxAbC123@im.wechat";

/**
 * Whether the filesystem holding `dir` distinguishes file names by case. On a
 * case-insensitive volume (macOS APFS default) two ids that differ only in case
 * name the same file, so a raw-id lookup cannot miss what was stored under the
 * resolved id — that is a filesystem property, not store behavior.
 */
function isCaseSensitiveFilesystem(dir: string): boolean {
  const probeDir = path.join(dir, ".case-probe");
  mkdirSync(probeDir, { recursive: true });
  writeFileSync(path.join(probeDir, "A.json"), "x");
  writeFileSync(path.join(probeDir, "a.json"), "y");
  return readdirSync(probeDir).length === 2;
}
const resolvedId = resolveCognitiveUserId(undefined, senderId);
if (!resolvedId) {
  throw new Error("resolveCognitiveUserId returned nothing for a sender id");
}

describe("cognitive stores under a user id that contains uppercase letters", () => {
  it("resolves to a lowercased id", () => {
    expect(resolvedId).toBe("wxabc123@im.wechat");
  });

  it("only finds persona and corrections stored under the resolved id", async () => {
    const personas = new PersonaStore(configDir);
    await personas.update("main", resolvedId, (persona) => ({
      ...persona,
      identity: { ...persona.identity, displayName: "Kai" },
    }));
    const corrections = new CorrectionStore(configDir);
    await corrections.addOrReinforce("main", resolvedId, {
      id: "c1",
      domain: "coding",
      trigger: "t",
      mistake: "m",
      correction: "c",
      provenance: "self",
      reinforcedCount: 1,
      createdAt: Date.now(),
      lastReinforced: Date.now(),
    });

    expect((await personas.load("main", resolvedId))?.identity.displayName).toBe("Kai");
    expect(await corrections.listActive("main", resolvedId)).toHaveLength(1);

    // The stores key files by the id exactly as given: the directory listing
    // holds the byte-exact resolved id and never the raw sender id. readdir is
    // case-preserving, so this holds on case-insensitive filesystems too.
    expect(await personas.listUserIds("main")).toEqual([resolvedId]);
    expect(await corrections.listUserIds("main")).toEqual([resolvedId]);

    // A lookup with the raw sender id misses both — but only where the
    // filesystem itself distinguishes case (see isCaseSensitiveFilesystem).
    if (isCaseSensitiveFilesystem(configDir)) {
      expect(await personas.load("main", senderId)).toBeUndefined();
      expect(await corrections.listActive("main", senderId)).toHaveLength(0);
    }
  });
});

import { createHash } from "node:crypto";
import { chmodSync, existsSync, statSync } from "node:fs";
import { copyFileSync, mkdirSync, readdirSync, rmSync, rmdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

/**
 * One isolated conversation store per session, under agy's own home, as Orca
 * gives each Antigravity chat its own `--app-data-dir` slot: agy keeps its
 * sign-in and its conversations in the same store, so without a slot every
 * chat would share the user's own list of conversations.
 *
 * The slot carries agy's settings and links to its plugins and skills, and
 * never a credential: agy finds its own sign-in where it keeps it.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/antigravity/sessions/antigravity-session-store.ts
 */

export type AntigravitySessionSlot = {
  /** Sixteen hex characters, the same for the same session every time. */
  name: string;
  geminiDir: string;
  dir: string;
  /** What agy is given: it joins `--app-data-dir` beneath `--gemini-dir` even when the path is absolute. */
  appDataArg: string;
};

const SLOT_PREFIX = "kaijibot-";
const SLOT_NAME_PATTERN = /^[0-9a-f]{16}$/;
/** Folders of agy's own the chat may use: its plugins and its skills. */
const SHARED_FOLDERS = ["plugin_data", "skills"] as const;
/** The one file copied into a slot: the user's agy settings, which carry no credential. */
const SHARED_SETTINGS_FILE = "settings.json";

export function antigravitySlotName(sessionKey: string): string {
  return createHash("sha256").update(sessionKey).digest("hex").slice(0, 16);
}

export function prepareAntigravitySessionSlot(input: {
  homeDir: string;
  sessionKey: string;
}): Promise<AntigravitySessionSlot> {
  return Promise.resolve(prepareAntigravitySessionSlotSync(input));
}

export function prepareAntigravitySessionSlotSync(input: {
  homeDir: string;
  sessionKey: string;
  /** agy's home by another name: where it keeps its sign-in when that is not under `homeDir`. */
  geminiDir?: string;
}): AntigravitySessionSlot {
  const geminiDir = input.geminiDir || join(input.homeDir, ".gemini");
  const name = antigravitySlotName(input.sessionKey);
  const folder = `${SLOT_PREFIX}${name}`;
  const dir = join(geminiDir, "sessions", folder);
  mkdirSync(join(dir, "conversations"), { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    chmodSync(dir, 0o700);
  }
  // agy's own store inside its home, where its settings live.
  const canonical = join(geminiDir, "antigravity-cli");
  const settings = join(canonical, SHARED_SETTINGS_FILE);
  if (isFile(settings)) {
    copyFileSync(settings, join(dir, SHARED_SETTINGS_FILE));
  }
  for (const folderName of SHARED_FOLDERS) {
    const target = join(canonical, folderName);
    const link = join(dir, folderName);
    if (isDirectory(target) && !existsSync(link)) {
      try {
        symlinkSync(target, link, "dir");
      } catch {
        // A chat without the user's plugins or skills still runs.
      }
    }
  }
  return { name, geminiDir, dir, appDataArg: join("sessions", folder) };
}

/** Removes a session's slot, and the folder of slots once none is left. */
export function removeAntigravitySessionSlot(slot: AntigravitySessionSlot): void {
  if (!SLOT_NAME_PATTERN.test(slot.name)) {
    throw new Error(
      `Refusing to remove a slot whose name would leave agy's sessions folder: ${slot.name}`,
    );
  }
  const expected = join(slot.geminiDir, "sessions", `${SLOT_PREFIX}${slot.name}`);
  if (expected !== slot.dir) {
    throw new Error(`Refusing to remove a slot whose name does not match its folder: ${slot.dir}`);
  }
  rmSync(slot.dir, { recursive: true, force: true });
  const parent = join(slot.geminiDir, "sessions");
  if (readdirSync(parent).length === 0) {
    rmdirSync(parent);
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The settings storages of pi-coding-agent 0.79.4
 * (`dist/core/settings-manager.js`, MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi): the two settings files, and an
 * in-memory pair for a prepared snapshot.
 */

import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { resolvePath } from "./paths.js";
import type { SettingsScope, SettingsStorage } from "./settings-types.js";

/** The project directory the settings file lives in (`<cwd>/.pi/settings.json`). */
export const CONFIG_DIR_NAME = ".pi";

/** pi's `proper-lockfile` treats a lock whose directory stopped being updated as stale after this long. */
const LOCK_STALE_MS = 10_000;
const LOCK_ATTEMPTS = 10;
const LOCK_RETRY_DELAY_MS = 20;

/** Another holder has the lock on a settings file. */
class SettingsLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsLockError";
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeLock(lockDir: string): void {
  try {
    rmdirSync(lockDir);
  } catch (error) {
    // Released meanwhile
    if (errorCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

/**
 * Whether the lock is stale. A lock that was released between two calls
 * counts as stale: removing it is a no-op and the lock is taken right after.
 */
function isLockStale(lockDir: string): boolean {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(lockDir).mtimeMs;
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      return true;
    }
    throw error;
  }
  return mtimeMs < Date.now() - LOCK_STALE_MS;
}

/**
 * Takes the lock on a settings file and returns its release. The lock is a
 * `<file>.lock` directory, the convention of pi's `proper-lockfile`, so a
 * lock either engine leaves is seen by the other. A stale lock is removed.
 */
function acquireLock(file: string, checkStale: boolean): () => void {
  const lockDir = `${file}.lock`;
  try {
    mkdirSync(lockDir);
  } catch (error) {
    if (errorCode(error) !== "EEXIST") {
      throw error;
    }
    if (!checkStale || !isLockStale(lockDir)) {
      throw new SettingsLockError("Lock file is already being held");
    }
    removeLock(lockDir);
    return acquireLock(file, false);
  }
  return () => removeLock(lockDir);
}

function acquireLockSyncWithRetry(file: string): () => void {
  for (let attempt = 1; attempt <= LOCK_ATTEMPTS; attempt++) {
    try {
      return acquireLock(file, true);
    } catch (error) {
      if (!(error instanceof SettingsLockError) || attempt === LOCK_ATTEMPTS) {
        throw error;
      }
      // Sleep synchronously: the settings file is read before the loop runs
      sleepSync(LOCK_RETRY_DELAY_MS);
    }
  }
  throw new Error("Failed to acquire settings lock");
}

/** Windows can refuse to rename over a file another process holds open; then the text is copied into it. */
function renameOrCopySync(tempPath: string, path: string): void {
  try {
    renameSync(tempPath, path);
  } catch (error) {
    const code = errorCode(error);
    if (process.platform !== "win32" || (code !== "EPERM" && code !== "EEXIST")) {
      throw error;
    }
    copyFileSync(tempPath, path);
    rmSync(tempPath, { force: true });
  }
}

/**
 * Replaces a settings file's content in one step: pi rewrote the file in
 * place, which let a concurrent reader see half of it. The new text is
 * written beside the file and renamed over it; a file that already exists
 * keeps its mode.
 */
function replaceFileContentSync(path: string, content: string): void {
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o666;
  const tempPath = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, content, { encoding: "utf-8", mode });
    renameOrCopySync(tempPath, path);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

/** The two settings files: `<agentDir>/settings.json` and `<cwd>/.pi/settings.json`. */
export class FileSettingsStorage implements SettingsStorage {
  readonly globalSettingsPath: string;
  readonly projectSettingsPath: string;

  constructor(cwd: string, agentDir: string) {
    const resolvedCwd = resolvePath(cwd);
    const resolvedAgentDir = resolvePath(agentDir);
    this.globalSettingsPath = join(resolvedAgentDir, "settings.json");
    this.projectSettingsPath = join(resolvedCwd, CONFIG_DIR_NAME, "settings.json");
  }

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const path = scope === "global" ? this.globalSettingsPath : this.projectSettingsPath;
    const dir = dirname(path);
    let release: (() => void) | undefined;
    try {
      // Only create directory and lock if file exists or we need to write
      const fileExists = existsSync(path);
      if (fileExists) {
        release = acquireLockSyncWithRetry(path);
      }
      const current = fileExists ? readFileSync(path, "utf-8") : undefined;
      const next = fn(current);
      if (next !== undefined) {
        // Only create directory when we actually need to write
        if (!existsSync(dir)) {
          mkdirSync(dir, { recursive: true });
        }
        if (!release) {
          release = acquireLockSyncWithRetry(path);
        }
        replaceFileContentSync(path, next);
      }
    } finally {
      if (release) {
        release();
      }
    }
  }
}

/** Two settings texts in memory; the project one starts empty. */
export class InMemorySettingsStorage implements SettingsStorage {
  private global: string | undefined;
  private project: string | undefined;

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const current = scope === "global" ? this.global : this.project;
    const next = fn(current);
    if (next !== undefined) {
      if (scope === "global") {
        this.global = next;
      } else {
        this.project = next;
      }
    }
  }
}

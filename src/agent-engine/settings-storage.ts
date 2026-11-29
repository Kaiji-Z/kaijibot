/**
 * The settings storages of pi-coding-agent 0.79.4
 * (`dist/core/settings-manager.js`, MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi): the two settings files, and an
 * in-memory pair for a prepared snapshot.
 */

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { replaceFileContentSync } from "./atomic-file.js";
import { acquireFileLockSyncWithRetry } from "./file-lock.js";
import { resolvePath } from "./paths.js";
import type { SettingsScope, SettingsStorage } from "./settings-types.js";

/** The project directory the settings file lives in (`<cwd>/.pi/settings.json`). */
export const CONFIG_DIR_NAME = ".pi";

/** pi's settings manager takes its file lock up to ten times, 20 ms apart. */
const LOCK_ATTEMPTS = 10;
const LOCK_RETRY_DELAY_MS = 20;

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
        release = acquireFileLockSyncWithRetry(path, {
          attempts: LOCK_ATTEMPTS,
          delayMs: LOCK_RETRY_DELAY_MS,
        });
      }
      const current = fileExists ? readFileSync(path, "utf-8") : undefined;
      const next = fn(current);
      if (next !== undefined) {
        // Only create directory when we actually need to write
        if (!existsSync(dir)) {
          mkdirSync(dir, { recursive: true });
        }
        release ??= acquireFileLockSyncWithRetry(path, {
          attempts: LOCK_ATTEMPTS,
          delayMs: LOCK_RETRY_DELAY_MS,
        });
        replaceFileContentSync(path, next);
      }
    } finally {
      release?.();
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

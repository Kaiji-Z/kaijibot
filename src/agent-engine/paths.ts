/**
 * Path helpers of the session store, ported from pi-coding-agent 0.79.4
 * (`dist/utils/paths.js`, MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi) so both engines resolve a session
 * path to the same absolute file.
 */

import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Expands a leading `~` and converts `file://` URLs; other inputs come back unchanged. */
export function normalizePath(input: string): string {
  const home = homedir();
  if (input === "~") {
    return home;
  }
  if (input.startsWith("~/") || (process.platform === "win32" && input.startsWith("~\\"))) {
    return join(home, input.slice(2));
  }
  if (input.startsWith("file://")) {
    return fileURLToPath(input);
  }
  return input;
}

/** Resolves a path against `baseDir` (the process cwd by default). */
export function resolvePath(input: string, baseDir = process.cwd()): string {
  const normalized = normalizePath(input);
  return isAbsolute(normalized) ? resolve(normalized) : resolve(normalizePath(baseDir), normalized);
}

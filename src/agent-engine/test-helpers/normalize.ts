import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ScenarioPaths } from "./run-scenario.js";

/**
 * Request-payload normalization for cross-engine and cross-run comparisons.
 *
 * A few parts of what the engine sends legitimately differ between machines
 * and runs without being engine behavior: the temp-home paths, the checkout
 * location, and the host/os/node versions quoted in the system prompt's
 * Runtime line. Everything else must compare byte for byte.
 */

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(MODULE_DIR, "..", "..", "..", "..");
// Captured at import time: withTempHome overrides HOME while a scenario runs.
const REAL_HOME = process.env.HOME ?? process.env.USERPROFILE;
const ABBREVIATED_REPO_ROOT =
  REAL_HOME && REPO_ROOT.startsWith(`${REAL_HOME}${path.sep}`)
    ? `~${REPO_ROOT.slice(REAL_HOME.length)}`
    : undefined;

const VOLATILE_SEGMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/host=\S+(?= \|)/gu, "host=<HOST>"],
  [/os=[^|\n]*?(?= \|)/gu, "os=<OS>"],
  [/node=\S+(?= \|)/gu, "node=<NODE>"],
];

export function normalizeText(text: string, paths: Pick<ScenarioPaths, "home">): string {
  let out = text.replaceAll(paths.home, "<HOME>").replaceAll(REPO_ROOT, "<REPO>");
  if (ABBREVIATED_REPO_ROOT) {
    out = out.replaceAll(ABBREVIATED_REPO_ROOT, "<REPO>");
  }
  for (const [pattern, replacement] of VOLATILE_SEGMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Deep-copies `value`, normalizing every string in it. */
export function normalizeValue<T>(value: T, paths: Pick<ScenarioPaths, "home">): T {
  if (typeof value === "string") {
    return normalizeText(value, paths) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue(item, paths)) as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = normalizeValue(item, paths);
    }
    return out as T;
  }
  return value;
}

/**
 * Path helpers of the session store and the file tools, ported from
 * pi-coding-agent 0.79.4 (`dist/utils/paths.js`, MIT License, Copyright Mario
 * Zechner, https://github.com/earendil-works/pi) so a session or file path
 * resolves to the same absolute file pi's loop resolved it to.
 */

import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Unicode space characters that `normalizeUnicodeSpaces` replaces with a regular space. */
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

export interface NormalizePathOptions {
  /** Trim the whole input before anything else. */
  trim?: boolean;
  /** Replace Unicode space characters with a regular space. */
  normalizeUnicodeSpaces?: boolean;
  /** Drop a leading `@`. */
  stripAtPrefix?: boolean;
  /** Expand a leading `~`. On unless set to `false`. */
  expandTilde?: boolean;
  /** Home directory used for the expansion; the process home directory by default. */
  homeDir?: string;
}

/**
 * Expands a leading `~` and converts `file://` URLs; with the options it also
 * trims, replaces Unicode spaces and drops a leading `@`. Other inputs come
 * back unchanged.
 */
export function normalizePath(input: string, options?: NormalizePathOptions): string {
  let normalized = options?.trim ? input.trim() : input;
  if (options?.normalizeUnicodeSpaces) {
    normalized = normalized.replace(UNICODE_SPACES, " ");
  }
  if (options?.stripAtPrefix && normalized.startsWith("@")) {
    normalized = normalized.slice(1);
  }
  if (options?.expandTilde ?? true) {
    const home = options?.homeDir ?? homedir();
    if (normalized === "~") {
      return home;
    }
    if (
      normalized.startsWith("~/") ||
      (process.platform === "win32" && normalized.startsWith("~\\"))
    ) {
      return join(home, normalized.slice(2));
    }
  }
  if (normalized.startsWith("file://")) {
    return fileURLToPath(normalized);
  }
  return normalized;
}

/** Resolves a path against `baseDir` (the process cwd by default). */
export function resolvePath(
  input: string,
  baseDir = process.cwd(),
  options?: NormalizePathOptions,
): string {
  const normalized = normalizePath(input, options);
  const normalizedBaseDir = normalizePath(baseDir);
  return isAbsolute(normalized) ? resolve(normalized) : resolve(normalizedBaseDir, normalized);
}

/** The environment variable that moves pi's agent directory (`dist/config.js`). */
export const ENV_AGENT_DIR = "PI_CODING_AGENT_DIR";

/**
 * pi's agent directory, where `auth.json` and `models.json` live by default:
 * `PI_CODING_AGENT_DIR` when set, else `~/.pi/agent`. KaijiBot points the
 * variable at its own agent directory (`ensureKaijiBotAgentEnv`) and passes
 * the paths explicitly, so this is the fallback of a default argument.
 */
export function getAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const envDir = env[ENV_AGENT_DIR];
  if (envDir) {
    return normalizePath(envDir);
  }
  return join(homedir(), ".pi", "agent");
}

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isTruthyEnvValue } from "./env.js";

export const DEFAULT_NPM_REGISTRY = "https://registry.npmjs.org";

// `KAIJIBOT_UPDATE_LOOKUP_LEGACY=1` keeps the version lookup as it was through v2026.12.9:
// the public registry only, 3.5 s to answer.
export const UPDATE_LOOKUP_LEGACY_ENV = "KAIJIBOT_UPDATE_LOOKUP_LEGACY";

const LOOKUP_TIMEOUT_MS = 10_000;
const LEGACY_LOOKUP_TIMEOUT_MS = 3_500;
const LOOKUP_TIMEOUT_FLOOR_MS = 250;

export function isUpdateLookupLegacy(env: NodeJS.ProcessEnv = process.env): boolean {
  return isTruthyEnvValue(env[UPDATE_LOOKUP_LEGACY_ENV]);
}

/**
 * How long a registry lookup may take. Through v2026.12.9 it was 3.5 s, and on a line where
 * registry.npmjs.org answers in 2-4 s (measured 2026-12-09) the lookup timed out, `update`
 * read "latest (unknown)" and asked to confirm a downgrade of what was an upgrade.
 */
export function resolveNpmLookupTimeoutMs(timeoutMs?: number, env?: NodeJS.ProcessEnv): number {
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs)) {
    return Math.max(LOOKUP_TIMEOUT_FLOOR_MS, timeoutMs);
  }
  return isUpdateLookupLegacy(env) ? LEGACY_LOOKUP_TIMEOUT_MS : LOOKUP_TIMEOUT_MS;
}

function readRegistryFromEnv(env: NodeJS.ProcessEnv): string | null {
  const configured = env.npm_config_registry?.trim() || env.NPM_CONFIG_REGISTRY?.trim();
  return configured ? normalizeNpmRegistryUrl(configured) : null;
}

/**
 * The registry named by the environment: what npm is configured with when a mirror or a
 * private registry is set that way, passed down as `npm_config_registry`.
 */
export function resolveNpmRegistry(env: NodeJS.ProcessEnv = process.env): string {
  if (isUpdateLookupLegacy(env)) {
    return DEFAULT_NPM_REGISTRY;
  }
  return readRegistryFromEnv(env) ?? DEFAULT_NPM_REGISTRY;
}

/**
 * The registry an `npm i -g kaijibot@<tag>` run in `cwd` talks to. npm does not pass its
 * configured registry down to the programs it starts, so the lookup follows npm's own sources
 * in npm's order: the environment, then the `.npmrc` of the working directory, then the
 * user's. (npm's global and builtin files come after those and name no registry in a
 * standard install.) They are read rather than asked of npm, which would cost an npm start
 * on every lookup. A value that is not an http(s) address is passed over, and the public
 * registry stands in when nothing names one.
 */
export async function resolveNpmInstallRegistry(params?: {
  /** Where npm would run: the working directory when omitted. */
  cwd?: string | null;
  env?: NodeJS.ProcessEnv;
  /** The user's home directory: that of this process when omitted. */
  home?: string | null;
}): Promise<string> {
  const env = params?.env ?? process.env;
  if (isUpdateLookupLegacy(env)) {
    return DEFAULT_NPM_REGISTRY;
  }
  const fromEnv = readRegistryFromEnv(env);
  if (fromEnv) {
    return fromEnv;
  }
  const cwd = params?.cwd === undefined ? tryResolveWorkingDirectory() : params.cwd;
  const files = [
    cwd ? path.join(cwd, ".npmrc") : null,
    resolveUserNpmrcPath({ cwd, env, home: params?.home }),
  ];
  for (const file of files) {
    if (!file) {
      continue;
    }
    const registry = await readRegistryFromNpmrc(file);
    if (registry) {
      return registry;
    }
  }
  return DEFAULT_NPM_REGISTRY;
}

function tryResolveWorkingDirectory(): string | null {
  try {
    return process.cwd();
  } catch {
    return null;
  }
}

function resolveUserNpmrcPath(params: {
  cwd: string | null;
  env: NodeJS.ProcessEnv;
  home?: string | null;
}): string | null {
  const configured =
    params.env.npm_config_userconfig?.trim() || params.env.NPM_CONFIG_USERCONFIG?.trim();
  if (configured) {
    // npm resolves a relative path against the working directory.
    return path.resolve(params.cwd ?? "", configured);
  }
  const home = params.home ?? os.homedir();
  return home ? path.join(home, ".npmrc") : null;
}

/** The `registry` the file last assigns, as npm reads it; null when it assigns none usable. */
async function readRegistryFromNpmrc(file: string): Promise<string | null> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch {
    return null;
  }
  let assigned: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*registry\s*=\s*(.*)$/.exec(line);
    if (match?.[1] != null) {
      assigned = match[1].trim();
    }
  }
  // An `${NAME}` reference is left for npm to expand; nothing is guessed in its place.
  if (!assigned || assigned.includes("${")) {
    return null;
  }
  const quoted = /^(["'])(.*)\1$/.exec(assigned);
  return normalizeNpmRegistryUrl(quoted?.[2] ?? assigned);
}

/** An http(s) registry base URL without trailing slash, or null for anything else. */
export function normalizeNpmRegistryUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

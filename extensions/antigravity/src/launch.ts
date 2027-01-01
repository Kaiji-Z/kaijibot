import { statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { prepareAntigravitySessionSlotSync } from "./session-slot.ts";
import type { AntigravitySessionSlot } from "./session-slot.ts";

/**
 * How `agy acp` is started for one chat: the vendor's own command, on agy's
 * own home and login, with one isolated session slot.
 *
 * Adapted from Orca (https://github.com/stablyai/orca), MIT License,
 * Copyright (c) 2026 Lovecast Inc. — src/main/antigravity/acp/antigravity-acp-launch-spec.ts
 */

export const AGY_COMMAND = "agy";
/** Approves tools, not plans; a build without it stays managed. */
export const AGY_SKIP_PERMISSIONS_FLAG = "--dangerously-skip-permissions";
/** Where agy installs itself, relative to the user's home, looked at after PATH. */
export const ANTIGRAVITY_INSTALL_DIRECTORIES_RELATIVE: readonly string[] = [
  join(".gemini", "bin"),
  join(".local", "bin"),
];
/** A background updater can replace agy mid-run; Orca turns it off for its launches. */
export const AGY_CLI_DISABLE_AUTO_UPDATE_ENV = "AGY_CLI_DISABLE_AUTO_UPDATE";

export type AntigravityLaunch = {
  command: string;
  args: string[];
  /** Added over the environment agy inherits. */
  env?: Record<string, string>;
  /** Removed from the environment agy inherits. */
  envRemove?: string[];
  cwd?: string;
  slot?: AntigravitySessionSlot;
};

/** What `buildAntigravityLaunch` returns: a launch that always names its slot. */
export type AntigravityLaunchWithSlot = AntigravityLaunch & { slot: AntigravitySessionSlot };

export type AntigravityLaunchErrorCode = "AGY_NOT_FOUND" | "AGY_HOME_INVALID";

export class AntigravityLaunchError extends Error {
  readonly code: AntigravityLaunchErrorCode;
  constructor(code: AntigravityLaunchErrorCode, message: string) {
    super(message);
    this.name = "AntigravityLaunchError";
    this.code = code;
  }
}

type LaunchEnv = Record<string, string | undefined>;

const WINDOWS_COMMAND_NAMES = ["agy.exe", "agy.cmd", "agy.bat", "agy"] as const;

/** `agy` on PATH resolves through the shell; a copy in an install directory is named in full. */
export function resolveAgyCommand(input: {
  env: LaunchEnv;
  command?: string;
  platform?: NodeJS.Platform;
}): string {
  if (input.command) {
    return input.command;
  }
  const platform = input.platform ?? process.platform;
  const names = platform === "win32" ? WINDOWS_COMMAND_NAMES : [AGY_COMMAND];
  const pathValue = input.env.PATH ?? input.env.path ?? "";
  for (const directory of pathValue.split(delimiter)) {
    if (directory && names.some((name) => isExecutable(join(directory, name)))) {
      return AGY_COMMAND;
    }
  }
  const home = input.env.HOME ?? input.env.USERPROFILE ?? "";
  if (home) {
    for (const relative of ANTIGRAVITY_INSTALL_DIRECTORIES_RELATIVE) {
      const candidate = join(home, relative, AGY_COMMAND);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  throw new AntigravityLaunchError(
    "AGY_NOT_FOUND",
    `The Antigravity command "${AGY_COMMAND}" was not found on PATH or in ${ANTIGRAVITY_INSTALL_DIRECTORIES_RELATIVE.map(
      (relative) => `~/${relative}`,
    ).join(", ")}.`,
  );
}

/**
 * The environment agy's own questions run in (`agy login --status`, `agy usage`): they take no
 * flag for agy's home, so when the operator named agy's `~/.gemini` under another home, that
 * home is given to them. Nothing else is touched.
 */
export function antigravityProbeEnv(
  env: LaunchEnv,
  geminiDir: string | undefined,
): Record<string, string | undefined> {
  const named = geminiDir?.trim();
  if (!named || !isAbsolute(named) || basename(named) !== ".gemini") {
    return env;
  }
  const home = dirname(named);
  return {
    ...env,
    HOME: home,
    // Windows names its home USERPROFILE; it is moved only when the environment had one.
    ...(env.USERPROFILE !== undefined ? { USERPROFILE: home } : {}),
  };
}

export function buildAntigravityLaunch(input: {
  env: LaunchEnv;
  sessionKey: string;
  cwd?: string;
  /** An explicit command, used as given. */
  command?: string;
  /**
   * Where agy keeps its sign-in and settings, when that is not `~/.gemini` under the inherited
   * home: absolute, and the only home agy is then given.
   */
  geminiDir?: string;
  /** Only when the operator chose full access: the flag skips agy's own permission checks. */
  fullAccess?: boolean;
  platform?: NodeJS.Platform;
}): AntigravityLaunchWithSlot {
  const platform = input.platform ?? process.platform;
  const command = resolveAgyCommand({ env: input.env, command: input.command, platform });
  const named = input.geminiDir?.trim();
  if (named && !isAbsolute(named)) {
    throw new AntigravityLaunchError(
      "AGY_HOME_INVALID",
      `The antigravity plugin's geminiDir setting must be an absolute path; got "${named}".`,
    );
  }
  const home = input.env.HOME ?? input.env.USERPROFILE ?? "";
  if (!named && !home) {
    throw new AntigravityLaunchError(
      "AGY_NOT_FOUND",
      "The user's home directory is not set, so agy's home cannot be named. Set the antigravity plugin's geminiDir setting to where agy keeps its sign-in.",
    );
  }
  const slot = prepareAntigravitySessionSlotSync({
    homeDir: home,
    sessionKey: input.sessionKey,
    ...(named ? { geminiDir: named } : {}),
  });
  // Orca's host route leaves an inherited GEMINI_API_KEY alone: agy uses it only where its own settings pick a key provider.
  const envRemove = Object.keys(input.env).filter(
    (key) =>
      platform === "win32" &&
      key.toUpperCase() === AGY_CLI_DISABLE_AUTO_UPDATE_ENV &&
      key !== AGY_CLI_DISABLE_AUTO_UPDATE_ENV,
  );
  return {
    command,
    args: [
      "acp",
      ...(input.fullAccess ? [AGY_SKIP_PERMISSIONS_FLAG] : []),
      "--gemini-dir",
      slot.geminiDir,
      "--app-data-dir",
      slot.appDataArg,
    ],
    env: { [AGY_CLI_DISABLE_AUTO_UPDATE_ENV]: "true" },
    envRemove,
    cwd: input.cwd,
    slot,
  };
}

function isExecutable(path: string): boolean {
  try {
    const stats = statSync(path);
    return stats.isFile() && (process.platform === "win32" || (stats.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

/**
 * The state copy an eval gateway runs on. It is the real state directory minus
 * what the eval neither needs nor wants (the speech runtimes, the browser
 * profile, logs, queued outbound messages), with a sanitized config, every
 * absolute session path moved into the copy, and the files the tasks seed.
 *
 * The copy lives under `~/.cache/kaijibot-eval/<label>`: `/tmp` is swept
 * daily on this machine, and a label's copy must last as long as its results.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeConfig } from "../ab/setup.js";
import type { SeedFile } from "./types.js";

export const DEFAULT_EVAL_ROOT = path.join(os.homedir(), ".cache", "kaijibot-eval");
/**
 * Between the A/B ports (18795, 18796) and the browser control and CDP range
 * production may use; not production's gateway (18789) or bridge (18790).
 */
export const EVAL_PORT = 18797;
/** Top-level entries of the real state directory that are not copied. */
export const NOT_COPIED: readonly string[] = ["sherpa-speech", "browser", "logs", "delivery-queue"];

export type EvalCopy = {
  /** The fake home; the copy is `${homeDir}/.kaijibot`. */
  homeDir: string;
  stateDir: string;
  workspaceDir: string;
  port: number;
  copiedEntries: number;
  /** Config keys changed and paths moved; values are never listed. */
  changes: string[];
};

/** Loop switches the run sets, as `agents.defaults.loop.<name>` values. */
export type LoopSwitches = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function setPath(target: Record<string, unknown>, dotted: string, value: unknown): void {
  const keys = dotted.split(".");
  let node = target;
  for (const key of keys.slice(0, -1)) {
    const next = node[key];
    if (!isRecord(next)) {
      node[key] = {};
    }
    node = node[key] as Record<string, unknown>;
  }
  const last = keys[keys.length - 1];
  if (last !== undefined) {
    node[last] = value;
  }
}

/**
 * Every string that is the real state directory or lies below it is moved to
 * the same place inside the copy. Returns the rewritten value and how many
 * strings moved.
 */
export function rewritePaths(
  value: unknown,
  realStateDir: string,
  stateDir: string,
): { value: unknown; moved: number } {
  const moveTo = (absolute: string): string =>
    absolute === realStateDir
      ? stateDir
      : path.join(stateDir, absolute.slice(realStateDir.length + 1));
  if (typeof value === "string") {
    if (value === realStateDir || value.startsWith(`${realStateDir}/`)) {
      return { value: moveTo(value), moved: 1 };
    }
    return { value, moved: 0 };
  }
  if (Array.isArray(value)) {
    let moved = 0;
    const out = value.map((entry) => {
      const result = rewritePaths(entry, realStateDir, stateDir);
      moved += result.moved;
      return result.value;
    });
    return { value: out, moved };
  }
  if (isRecord(value)) {
    let moved = 0;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      const result = rewritePaths(entry, realStateDir, stateDir);
      moved += result.moved;
      out[key] = result.value;
    }
    return { value: out, moved };
  }
  return { value, moved: 0 };
}

/**
 * The config of the copy on top of the A/B sanitization: the cognitive layer
 * stays on, because the eval must see the prompt sections it injects; what it
 * would do between turns is off; stage timing is on for both sides of every
 * comparison, because it measures and changes nothing that is sent.
 */
export function applyEvalOverrides(
  config: Record<string, unknown>,
  loopSwitches: LoopSwitches,
  configSwitches: Record<string, unknown> = {},
): string[] {
  const changes: string[] = [];
  setPath(config, "cognitive.enabled", true);
  setPath(config, "cognitive.proactive.enabled", false);
  setPath(config, "cognitive.tasks.enabled", false);
  setPath(config, "cognitive.evolution.enabled", false);
  changes.push(
    "cognitive.enabled = true (the eval must see the cognitive prompt sections)",
    "cognitive.proactive.enabled = false",
    "cognitive.tasks.enabled = false",
    "cognitive.evolution.enabled = false (no evolution signals between attempts)",
  );
  const defaults = isRecord(config.agents) ? config.agents.defaults : undefined;
  const loop = {
    ...(isRecord(defaults) && isRecord(defaults.loop) ? defaults.loop : {}),
    stageTiming: true,
    ...loopSwitches,
  };
  setPath(config, "agents.defaults.loop", loop);
  const names = Object.keys(loopSwitches);
  changes.push(
    `agents.defaults.loop.stageTiming = true (measurement; both sides of a comparison carry it)`,
    `agents.defaults.loop switches set for this run: ${names.length === 0 ? "none" : names.join(", ")}`,
  );
  // The A/B arm's auto-thinking knobs, applied on their own config paths.
  for (const [fullPath, value] of Object.entries(configSwitches)) {
    setPath(config, fullPath, value);
    changes.push(`${fullPath} = ${JSON.stringify(value)}`);
  }
  return changes;
}

/** The label directory an eval run may write under; throws for anything outside `~/.cache`. */
export function resolveEvalHome(root: string, label: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(label)) {
    throw new Error(
      "the label may only use letters, digits, dot, underscore and dash (at most 48 characters)",
    );
  }
  const resolvedRoot = path.resolve(root);
  const cacheRoot = `${path.join(os.homedir(), ".cache")}/`;
  if (!resolvedRoot.startsWith(cacheRoot)) {
    throw new Error(`refusing to place eval copies under ${resolvedRoot}`);
  }
  return path.join(resolvedRoot, label);
}

/**
 * Makes the copy: removes an earlier one at `homeDir`, copies, sanitizes the
 * config, rewrites the session stores, writes the seed files. Nothing under the
 * real state directory is written.
 */
export function setupEvalCopy(params: {
  homeDir: string;
  realStateDir: string;
  realHome: string;
  port: number;
  token: string;
  loopSwitches: LoopSwitches;
  configSwitches?: Record<string, unknown>;
  seedFiles: readonly SeedFile[];
}): EvalCopy {
  if (params.realHome === params.homeDir || params.realStateDir.startsWith(params.homeDir)) {
    throw new Error("the eval home must differ from the real home");
  }
  if (params.homeDir.startsWith(`${params.realStateDir}/`)) {
    throw new Error("the eval home must not live under the real state directory");
  }
  if (!fs.existsSync(path.join(params.realStateDir, "kaijibot.json"))) {
    throw new Error(`${params.realStateDir} is not a state directory (no kaijibot.json)`);
  }
  fs.rmSync(params.homeDir, { recursive: true, force: true });
  const stateDir = path.join(params.homeDir, ".kaijibot");
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(params.homeDir, 0o700);

  let copiedEntries = 0;
  for (const entry of fs.readdirSync(params.realStateDir)) {
    if (NOT_COPIED.includes(entry)) {
      continue;
    }
    const copy = spawnSync("cp", ["-a", path.join(params.realStateDir, entry), stateDir], {
      encoding: "utf8",
    });
    if (copy.status !== 0) {
      throw new Error(`cp of ${entry} exited with ${String(copy.status)}`);
    }
    copiedEntries += 1;
  }
  fs.mkdirSync(path.join(stateDir, "delivery-queue"), { recursive: true });

  const configPath = path.join(stateDir, "kaijibot.json");
  const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as unknown;
  const sanitized = sanitizeConfig(parsed, {
    engine: "native",
    port: params.port,
    token: params.token,
    homeDir: params.homeDir,
    realStateDir: params.realStateDir,
  });
  const changes = [
    ...sanitized.changes,
    ...applyEvalOverrides(sanitized.config, params.loopSwitches, params.configSwitches ?? {}),
  ];
  fs.writeFileSync(configPath, `${JSON.stringify(sanitized.config, null, 2)}\n`, { mode: 0o600 });

  // The session stores name their transcript files by absolute path.
  const agentsDir = path.join(stateDir, "agents");
  let movedPaths = 0;
  if (fs.existsSync(agentsDir)) {
    for (const agent of fs.readdirSync(agentsDir)) {
      const store = path.join(agentsDir, agent, "sessions", "sessions.json");
      if (!fs.existsSync(store)) {
        continue;
      }
      const storeValue = JSON.parse(fs.readFileSync(store, "utf8")) as unknown;
      const rewritten = rewritePaths(storeValue, params.realStateDir, stateDir);
      if (rewritten.moved > 0) {
        fs.writeFileSync(store, `${JSON.stringify(rewritten.value, null, 2)}\n`, { mode: 0o600 });
        movedPaths += rewritten.moved;
      }
    }
  }
  changes.push(`session stores: ${String(movedPaths)} absolute path(s) moved into the copy`);

  for (const file of params.seedFiles) {
    const target = path.join(stateDir, file.relativePath);
    if (!target.startsWith(`${stateDir}/`)) {
      throw new Error(`seed file ${file.relativePath} escapes the copy`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content);
  }
  changes.push(`seed files written: ${String(params.seedFiles.length)}`);

  return {
    homeDir: params.homeDir,
    stateDir,
    workspaceDir: path.join(stateDir, "workspace"),
    port: params.port,
    copiedEntries,
    changes,
  };
}

/**
 * The two state copies the A/B gateways run on. Each copy is a full copy of the
 * real state directory placed under a fake home, with a sanitized config:
 * every channel, the cognitive layer, cron and the heartbeat are off, the
 * gateway port is the A/B port, and each copy names its loop in the config.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ENGINES, type Engine } from "./engines.js";
import type { GatewaySpec } from "./gateway.js";

export const DEFAULT_AB_ROOT = "/tmp/kb-ab";
export const PI_PORT = 18795;
export const NATIVE_PORT = 18796;

export function specFor(root: string, engine: Engine): GatewaySpec {
  return {
    engine,
    port: engine === "pi" ? PI_PORT : NATIVE_PORT,
    homeDir: path.join(root, `state-${engine}`),
  };
}

/**
 * Pins this process's state directory to a copy for as long as the returned
 * function is not called. The gateway client resolves its device stores from
 * the environment when it connects — the identity it signs with, and the
 * device token it stores when the gateway issues one — so a runner that
 * connects without this writes that token under the real state directory.
 */
export function pinProcessStateDir(stateDir: string): () => void {
  const previous = process.env.KAIJIBOT_STATE_DIR;
  process.env.KAIJIBOT_STATE_DIR = stateDir;
  return () => {
    if (previous === undefined) {
      delete process.env.KAIJIBOT_STATE_DIR;
    } else {
      process.env.KAIJIBOT_STATE_DIR = previous;
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function setPath(target: Record<string, unknown>, dotted: string, value: unknown): void {
  const keys = dotted.split(".");
  let node: Record<string, unknown> = target;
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

type RewriteContext = {
  homeDir: string;
  realStateDir: string;
  changes: string[];
};

/**
 * Values that point into the real `~/.kaijibot` are moved to the same place
 * inside the copy: the workspace, plugin paths, stores. Only strings that are
 * such paths are touched.
 */
function rewriteValue(value: unknown, at: string, ctx: RewriteContext): unknown {
  if (typeof value === "string") {
    const moveTo = (replacement: string): string => {
      ctx.changes.push(`${at}: path moved into the copy`);
      return replacement;
    };
    if (value === "~" || value.startsWith("~/")) {
      return moveTo(path.join(ctx.homeDir, value.slice(1)));
    }
    if (value === ctx.realStateDir || value.startsWith(`${ctx.realStateDir}/`)) {
      return moveTo(path.join(ctx.homeDir, ".kaijibot", value.slice(ctx.realStateDir.length)));
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) => rewriteValue(entry, `${at}[${String(index)}]`, ctx));
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        rewriteValue(entry, at === "" ? key : `${at}.${key}`, ctx),
      ]),
    );
  }
  return value;
}

export type SanitizeParams = {
  engine: Engine;
  port: number;
  token: string;
  homeDir: string;
  realStateDir: string;
};

/**
 * Returns the sanitized copy of a config plus the list of changed keys. The
 * function never reads the token back out and never logs values.
 */
export function sanitizeConfig(
  config: unknown,
  params: SanitizeParams,
): { config: Record<string, unknown>; changes: string[] } {
  if (!isRecord(config)) {
    throw new Error("kaijibot.json must hold a JSON object");
  }
  const ctx: RewriteContext = {
    homeDir: params.homeDir,
    realStateDir: params.realStateDir,
    changes: [],
  };
  const out = rewriteValue(config, "", ctx) as Record<string, unknown>;
  const changes = ctx.changes;

  const channels = isRecord(out.channels) ? Object.keys(out.channels) : [];
  for (const channel of channels) {
    setPath(out, `channels.${channel}.enabled`, false);
    changes.push(`channels.${channel}.enabled = false`);
  }
  setPath(out, "cognitive.enabled", false);
  setPath(out, "cognitive.proactive.enabled", false);
  setPath(out, "cognitive.tasks.enabled", false);
  changes.push(
    "cognitive.enabled = false",
    "cognitive.proactive.enabled = false",
    "cognitive.tasks.enabled = false",
  );
  setPath(out, "cron.enabled", false);
  changes.push("cron.enabled = false");
  // `logging.file` is read by `kaijibot status` only (`src/logging/log-file-path.ts`): the gateway's own
  // warn and error lines still go to the daily file under /tmp/kaijibot that every gateway shares.
  setPath(out, "logging.file", path.join(params.homeDir, ".kaijibot", "logs", "gateway-ab.log"));
  changes.push(
    "logging.file = <copy>/.kaijibot/logs/gateway-ab.log (read by `kaijibot status`; the gateway's warn/error lines still go to the shared /tmp/kaijibot daily log)",
  );
  const agents: Record<string, unknown> = { ...(isRecord(out.agents) ? out.agents : {}) };
  agents.defaults = {
    ...(isRecord(agents.defaults) ? agents.defaults : {}),
    heartbeat: { every: "0m" },
  };
  out.agents = agents;
  changes.push(
    'agents.defaults.heartbeat = { every: "0m" } (interval 0 disables the heartbeat runner)',
  );
  out.gateway = {
    ...(isRecord(out.gateway) ? out.gateway : {}),
    port: params.port,
    bind: "loopback",
    auth: { mode: "token", token: params.token },
  };
  changes.push(
    `gateway.port = ${String(params.port)}`,
    "gateway.bind = loopback",
    "gateway.auth = fresh token (value not logged)",
  );
  setPath(out, "gateway.tailscale.mode", "off");
  changes.push("gateway.tailscale.mode = off");
  // The default is KaijiBot's own loop, so each copy names its loop.
  const nativeLoop = params.engine === "native";
  setPath(out, "agents.defaults.nativeLoop", nativeLoop);
  changes.push(`agents.defaults.nativeLoop = ${nativeLoop ? "true" : "false"}`);
  return { config: out, changes };
}

export type CopyReport = { engine: Engine; seconds: number; stateDir: string; changes: string[] };

function clearDirectory(dir: string): number {
  if (!fs.existsSync(dir)) {
    return 0;
  }
  let removed = 0;
  for (const entry of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

/**
 * Copies the real state directory twice and sanitizes both configs. With
 * `fresh`, earlier copies at the two A/B paths are removed first; nothing else
 * under `root` is touched.
 */
export function setupCopies(params: {
  root: string;
  realStateDir: string;
  realHome: string;
  token: string;
  fresh: boolean;
}): CopyReport[] {
  if (params.root !== DEFAULT_AB_ROOT && !params.root.startsWith("/tmp/")) {
    throw new Error(`refusing to place A/B copies under ${params.root}`);
  }
  if (params.realStateDir.startsWith(params.root)) {
    throw new Error("the real state directory must not live under the A/B root");
  }
  const reports: CopyReport[] = [];
  for (const engine of ENGINES) {
    const spec = specFor(params.root, engine);
    const stateDir = path.join(spec.homeDir, ".kaijibot");
    if (fs.existsSync(spec.homeDir)) {
      if (!params.fresh) {
        throw new Error(`${spec.homeDir} exists; pass fresh to replace it`);
      }
      if (!spec.homeDir.startsWith(`${params.root}/state-`)) {
        throw new Error(`refusing to remove ${spec.homeDir}`);
      }
      fs.rmSync(spec.homeDir, { recursive: true, force: true });
    }
    fs.mkdirSync(spec.homeDir, { recursive: true });
    const started = Date.now();
    const copy = spawnSync("cp", ["-a", path.join(params.realStateDir, "."), stateDir], {
      encoding: "utf8",
    });
    if (copy.status !== 0) {
      throw new Error(
        `cp for ${engine} exited with ${String(copy.status)}: ${copy.stderr.slice(0, 300)}`,
      );
    }
    const configPath = path.join(stateDir, "kaijibot.json");
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as unknown;
    const sanitized = sanitizeConfig(parsed, {
      engine,
      port: spec.port,
      token: params.token,
      homeDir: spec.homeDir,
      realStateDir: params.realStateDir,
    });
    const tempPath = `${configPath}.ab-tmp`;
    fs.writeFileSync(tempPath, `${JSON.stringify(sanitized.config, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tempPath, configPath);
    const queued = clearDirectory(path.join(stateDir, "delivery-queue"));
    sanitized.changes.push(
      `delivery-queue: ${String(queued)} queued outbound entries removed from the copy`,
    );
    for (const required of [
      "kaijibot.json",
      path.join("agents", "main", "sessions", "sessions.json"),
    ]) {
      if (!fs.existsSync(path.join(stateDir, required))) {
        throw new Error(`copy of ${engine} is missing ${required}`);
      }
    }
    if (params.realHome === spec.homeDir) {
      throw new Error("the A/B home must differ from the real home");
    }
    reports.push({
      engine,
      seconds: Math.round((Date.now() - started) / 1000),
      stateDir,
      changes: sanitized.changes,
    });
  }
  return reports;
}

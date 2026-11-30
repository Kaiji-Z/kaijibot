/**
 * Starts one isolated gateway and talks to it over the gateway WebSocket
 * protocol. The handshake (connect challenge, scopes, ticks) is the repo's own
 * GatewayClient; this file only adds spawning, log capture and the wait for a
 * chat run's end.
 */

import { type ChildProcessByStdio, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { GatewayClient } from "../../gateway/client.js";
import { GATEWAY_CLIENT_MODES, GATEWAY_CLIENT_NAMES } from "../../utils/message-channel.js";
import { type Engine } from "./engines.js";
import { nodeBinary } from "./node-bin.js";
import {
  type ChatEnd,
  type RunEnd,
  RunTracker,
  readLifecycle,
  readStringField,
} from "./run-tracker.js";

export type { ChatEnd, Engine, RunEnd };
export { ENGINES } from "./engines.js";

export type GatewaySpec = {
  engine: Engine;
  port: number;
  /** Fake home; the state copy is `${homeDir}/.kaijibot`. */
  homeDir: string;
};

export function stateDirOf(spec: GatewaySpec): string {
  return path.join(spec.homeDir, ".kaijibot");
}

export function workspaceOf(spec: GatewaySpec): string {
  return path.join(stateDirOf(spec), "workspace");
}

/** Lines worth keeping from a verbose gateway log. */
const KEY_LINE = /embedded run (start|done)|\b1302\b|rate.?limit|\b(error|warn)\b/i;
const RING_LINES = 300;
const TRACE_LIMIT = 60;

export type AbGateway = {
  spec: GatewaySpec;
  pid: number;
  /** Log lines that matched the keep pattern, in order. */
  keyLines: readonly string[];
  /** Last lines of the log regardless of pattern, for failure reports. */
  tailLines: readonly string[];
  /** `durationMs` of the `embedded run done` line for a run, when it was logged. */
  runDurationMs: (runId: string) => number | null;
  /**
   * When the driver received the gateway's `embedded run start` (the first, if
   * a run retried) or `embedded run done` (the last) line of a run; null when
   * the line did not arrive.
   */
  runLineAt: (runId: string, phase: "start" | "done") => number | null;
  stop: () => Promise<void>;
};

function isTestEnvironmentKey(key: string): boolean {
  return key === "VITEST" || key === "KAIJIBOT_TEST_MINIMAL_GATEWAY";
}

/**
 * Adds hosts to both `NO_PROXY` spellings, merging the entries of the two so
 * that neither spelling can shadow the other's list.
 */
export function appendNoProxy(env: NodeJS.ProcessEnv, hosts: readonly string[]): void {
  const entries: string[] = [];
  for (const key of ["NO_PROXY", "no_proxy"]) {
    const value = env[key];
    if (value === undefined) {
      continue;
    }
    for (const entry of value.split(",")) {
      const trimmed = entry.trim();
      if (trimmed !== "" && !entries.includes(trimmed)) {
        entries.push(trimmed);
      }
    }
  }
  for (const host of hosts) {
    if (!entries.includes(host)) {
      entries.push(host);
    }
  }
  const merged = entries.join(",");
  env.NO_PROXY = merged;
  env.no_proxy = merged;
}

/**
 * Everything the gateway may resolve is pinned to the copy: the config root,
 * the config file and the effective home (so `~/.kaijibot/...` values in the
 * copied config land inside the copy too). Channels, cron, the canvas host and
 * the browser control server are off by environment as well as by config, and
 * the LAN mDNS advertisement is off (the copies must not be discoverable).
 *
 * The proxy variables are passed through unchanged. `directHosts` are appended
 * to `NO_PROXY`: on 2026-11-30 Node's connections through this machine's proxy
 * to the model host were reset, so the A/B sends model traffic to those hosts
 * directly while everything else still uses the proxy.
 */
export function gatewayEnv(
  spec: GatewaySpec,
  token: string,
  directHosts: readonly string[] = [],
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!isTestEnvironmentKey(key)) {
      env[key] = value;
    }
  }
  if (directHosts.length > 0) {
    appendNoProxy(env, directHosts);
  }
  const stateDir = stateDirOf(spec);
  return {
    ...env,
    KAIJIBOT_HOME: spec.homeDir,
    KAIJIBOT_STATE_DIR: stateDir,
    KAIJIBOT_CONFIG_PATH: path.join(stateDir, "kaijibot.json"),
    KAIJIBOT_GATEWAY_TOKEN: token,
    KAIJIBOT_SKIP_CHANNELS: "1",
    KAIJIBOT_SKIP_CRON: "1",
    KAIJIBOT_SKIP_CANVAS_HOST: "1",
    KAIJIBOT_SKIP_BROWSER_CONTROL_SERVER: "1",
    KAIJIBOT_DISABLE_BONJOUR: "1",
  };
}

/** The gateway process as spawned below: stdin closed, stdout and stderr piped. */
type GatewayProcess = ChildProcessByStdio<null, Readable, Readable>;

function waitForPort(params: {
  proc: GatewayProcess;
  port: number;
  tail: () => string[];
  timeoutMs: number;
}): Promise<void> {
  const deadline = Date.now() + params.timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = (): void => {
      if (params.proc.exitCode !== null) {
        reject(
          new Error(
            `gateway exited before listening (code ${String(params.proc.exitCode)}):\n${params.tail().join("\n")}`,
          ),
        );
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error(`timeout waiting for gateway port ${String(params.port)}`));
        return;
      }
      const socket = net.connect({ host: "127.0.0.1", port: params.port });
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

export async function startGateway(params: {
  repoRoot: string;
  spec: GatewaySpec;
  token: string;
  timeoutMs: number;
  directHosts?: readonly string[];
}): Promise<AbGateway> {
  // Started the way production starts (`node kaijibot.mjs gateway …`): Node version gate, compile cache and
  // the warning filter come from the launcher, not from importing dist directly.
  const launcher = path.join(params.repoRoot, "kaijibot.mjs");
  const builtEntry = path.join(params.repoRoot, "dist", "entry.js");
  if (!fs.existsSync(launcher) || !fs.existsSync(builtEntry)) {
    throw new Error(`${builtEntry} is missing; run pnpm build first`);
  }
  const proc: GatewayProcess = spawn(
    nodeBinary(),
    [launcher, "gateway", "--port", String(params.spec.port), "--bind", "loopback", "--verbose"],
    {
      cwd: params.repoRoot,
      env: gatewayEnv(params.spec, params.token, params.directHosts),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const tail: string[] = [];
  const key: { at: number; line: string }[] = [];
  const onLine = (line: string): void => {
    tail.push(line);
    if (tail.length > RING_LINES) {
      tail.shift();
    }
    if (KEY_LINE.test(line)) {
      key.push({ at: Date.now(), line });
    }
  };
  /** The first `start` and the last `done` line of a run: a retried run logs each of them more than once. */
  const findRunLine = (
    runId: string,
    phase: "start" | "done",
  ): { at: number; line: string } | null => {
    const pattern = new RegExp(`embedded run ${phase}: runId=${runId} `);
    const index =
      phase === "start"
        ? key.findIndex((entry) => pattern.test(entry.line))
        : key.findLastIndex((entry) => pattern.test(entry.line));
    return key[index] ?? null;
  };
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.setEncoding("utf8");
    createInterface({ input: stream }).on("line", onLine);
  }
  const exitError = new Error(`gateway exited (code ${String(proc.exitCode)})`);
  void proc.once("exit", () => {
    onLine(`[ab] gateway process exited with code ${String(proc.exitCode)}`);
  });
  try {
    await waitForPort({
      proc,
      port: params.spec.port,
      tail: () => tail.slice(-30),
      timeoutMs: params.timeoutMs,
    });
  } catch (error) {
    proc.kill("SIGKILL");
    throw error instanceof Error ? error : exitError;
  }
  if (proc.pid === undefined) {
    proc.kill("SIGKILL");
    throw new Error("gateway has no pid");
  }
  const pid = proc.pid;
  return {
    spec: params.spec,
    pid,
    keyLines: key.map((entry) => entry.line),
    tailLines: tail,
    runDurationMs: (runId) => {
      const entry = findRunLine(runId, "done");
      const match = entry === null ? null : /durationMs=(\d+)/.exec(entry.line);
      return match === null ? null : Number(match[1]);
    },
    runLineAt: (runId, phase) => findRunLine(runId, phase)?.at ?? null,
    stop: async () => {
      if (proc.exitCode === null) {
        proc.kill("SIGTERM");
        const exited = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), 8000);
          proc.once("exit", () => {
            clearTimeout(timer);
            resolve(true);
          });
        });
        if (!exited && proc.exitCode === null) {
          proc.kill("SIGKILL");
        }
      }
    },
  };
}

/* ------------------------------- connection ------------------------------- */

export type GatewayConnection = {
  request: <T>(method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<T>;
  /**
   * Sends one user turn; the ack returns at once and `end` settles on the
   * run's end: its final `chat` event, or (when the gateway reports a lifecycle
   * error and then stays silent) the lifecycle stream. `events` fills with a
   * compact trace of the run's `chat` and lifecycle events.
   */
  chatSend: (params: { sessionKey: string; message: string; timeoutMs: number }) => Promise<{
    runId: string;
    end: Promise<ChatEnd>;
    events: string[];
    /** When the turn started on the driver's clock; `wallMs` of `end` is measured from it. */
    sentAt: number;
  }>;
  close: () => void;
};

export async function connectGateway(params: {
  port: number;
  token: string;
  timeoutMs: number;
}): Promise<GatewayConnection> {
  const tracker = RunTracker.real();
  const runs = new Map<string, { events: string[]; sentAt: number }>();
  const runBySession = new Map<string, string>();
  let settleHello: (() => void) | undefined;
  let failHello: ((error: Error) => void) | undefined;
  const hello = new Promise<void>((resolve, reject) => {
    settleHello = resolve;
    failHello = reject;
  });
  const client = new GatewayClient({
    url: `ws://127.0.0.1:${String(params.port)}`,
    connectChallengeTimeoutMs: 0,
    token: params.token,
    clientName: GATEWAY_CLIENT_NAMES.CLI,
    clientDisplayName: "agent-engine-ab",
    clientVersion: "1.0.0",
    platform: process.platform,
    mode: GATEWAY_CLIENT_MODES.CLI,
    requestTimeoutMs: params.timeoutMs,
    onHelloOk: () => settleHello?.(),
    onConnectError: (error) => failHello?.(error),
    onClose: (code, reason) =>
      failHello?.(new Error(`gateway closed (${String(code)}): ${reason}`)),
    onEvent: (event) => {
      const payload: unknown = event.payload;
      // Agent events may carry an internal run id; the session key is unique per turn.
      const byRunId = readStringField(payload, "runId");
      const runId =
        byRunId !== undefined && tracker.has(byRunId)
          ? byRunId
          : runBySession.get(readStringField(payload, "sessionKey") ?? "");
      if (runId === undefined) {
        return;
      }
      const entry = runs.get(runId);
      if (entry === undefined) {
        return;
      }
      const elapsed = `${String(Date.now() - entry.sentAt)}ms`;
      if (event.event === "chat") {
        const state = readStringField(payload, "state");
        if (state === "final" || state === "error") {
          entry.events.push(`${elapsed} chat ${state}`);
          tracker.onChat(runId, payload);
        }
        return;
      }
      if (event.event !== "agent") {
        return;
      }
      const lifecycle = readLifecycle(payload);
      if (lifecycle === null) {
        return;
      }
      if (entry.events.length < TRACE_LIMIT) {
        entry.events.push(
          `${elapsed} agent ${lifecycle.phase}${lifecycle.error === undefined ? "" : ` ${lifecycle.error.slice(0, 160)}`}`,
        );
      }
      tracker.onLifecycle(runId, payload);
    },
  });
  client.start();
  const helloTimer = setTimeout(
    () => failHello?.(new Error("timeout waiting for gateway hello")),
    params.timeoutMs,
  );
  try {
    await hello;
  } finally {
    clearTimeout(helloTimer);
  }
  return {
    request: <T>(method: string, params?: Record<string, unknown>, timeoutMs?: number) =>
      client.request<T>(method, params, { timeoutMs: timeoutMs ?? null }),
    chatSend: async (send) => {
      const runId = randomUUID();
      const entry = { events: [] as string[], sentAt: Date.now() };
      const end = tracker.open(runId, send.timeoutMs, entry.sentAt);
      void end.then((result) => {
        entry.events.push(`settled ${result.state}`);
        runs.delete(runId);
        runBySession.delete(send.sessionKey);
      });
      runs.set(runId, entry);
      runBySession.set(send.sessionKey, runId);
      try {
        await client.request<{ runId?: unknown }>(
          "chat.send",
          {
            sessionKey: send.sessionKey,
            message: send.message,
            idempotencyKey: runId,
            timeoutMs: send.timeoutMs,
          },
          { timeoutMs: 30_000 },
        );
      } catch (error) {
        tracker.onChat(runId, {
          state: "error",
          errorMessage: `chat.send failed: ${String(error)}`,
        });
        throw error;
      }
      return { runId, end, events: entry.events, sentAt: entry.sentAt };
    },
    close: () => {
      client.stop();
    },
  };
}

/**
 * The eval gateway: one process started the way production starts (`node
 * kaijibot.mjs gateway`), pinned to the eval copy by environment, with its
 * whole log kept in a file and the write tripwire preloaded.
 *
 * The handshake and the chat connection are the A/B harness's
 * (`connectGateway` in `ab/gateway.ts`); this file only adds spawning with a
 * log file, the arrival times of the lines worth keeping, and the eval
 * environment.
 */

import { type ChildProcessByStdio, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { gatewayEnv } from "../ab/gateway.js";
import { nodeBinary } from "../ab/node-bin.js";

export type EvalGatewaySpec = {
  port: number;
  /** Fake home; the state copy is `${homeDir}/.kaijibot`. */
  homeDir: string;
};

export type KeyLine = { at: number; line: string };

export type EvalGateway = {
  spec: EvalGatewaySpec;
  pid: number;
  logPath: string;
  /** The lines worth keeping, with when the driver received them. */
  keyLines: readonly KeyLine[];
  /** Kept lines that contain `needle`, in order. */
  linesWith: (needle: string) => string[];
  /**
   * When the gateway logged the `embedded run <phase>` line of a run (the
   * first `start`, the last `done`); null when the line is not there.
   */
  runLineAt: (runId: string, phase: "start" | "done") => number | null;
  /** `durationMs` of a run's `embedded run done` line; null when not logged. */
  runDurationMs: (runId: string) => number | null;
  stop: () => Promise<void>;
};

/**
 * Log lines worth keeping: run boundaries, the context diagnostics, the
 * section breakdown, the tripwire, rate limits, errors and warnings.
 */
export const KEY_LINE =
  /embedded run (start|done)|\[context-diag\]|KAIJIBOT CONTEXT BREAKDOWN|^\[L\d\] |^\[unknown\] |^Total: ~|KAIJIBOT TOOL SCHEMAS|^Tool schemas:|^Largest schemas:|^Tools: |KAIJIBOT_EVAL_TRIPWIRE|\b1302\b|rate.?limit|\b(error|warn)\b/i;
const KEY_LINES_MAX = 50_000;

/**
 * Where the eval gateway writes its cache trace, inside the state copy: one
 * event per model request with the system prompt's digest and text and a
 * fingerprint per message (`KAIJIBOT_CACHE_TRACE`). Message texts and the user
 * prompt are left out: the transcript already has them.
 */
export const CACHE_TRACE_FILE = path.join("logs", "eval-cache-trace.jsonl");

export function cacheTracePath(copy: { stateDir: string }): string {
  return path.join(copy.stateDir, CACHE_TRACE_FILE);
}

/**
 * The environment of the eval gateway: the A/B environment (everything the
 * gateway may resolve is pinned to the copy; channels, cron, canvas host and
 * browser control server off; not discoverable) plus the tripwire preload,
 * the switch against downloading the speech runtimes the copy left behind, and
 * the cache trace.
 */
export function evalGatewayEnv(params: {
  spec: EvalGatewaySpec;
  token: string;
  tripwire: string;
  realStateDir: string;
  directHosts?: readonly string[];
  debugContext: boolean;
}): NodeJS.ProcessEnv {
  const env = gatewayEnv({ engine: "native", ...params.spec }, params.token, params.directHosts);
  const nodeOptions = env.NODE_OPTIONS?.trim();
  env.NODE_OPTIONS = `${nodeOptions ? `${nodeOptions} ` : ""}--import=${params.tripwire}`;
  env.KAIJIBOT_EVAL_REAL_STATE_DIR = params.realStateDir;
  env.SHERPA_ONNX_AUTO_DOWNLOAD = "0";
  env.KAIJIBOT_CACHE_TRACE = "1";
  env.KAIJIBOT_CACHE_TRACE_FILE = cacheTracePath({
    stateDir: path.join(params.spec.homeDir, ".kaijibot"),
  });
  env.KAIJIBOT_CACHE_TRACE_MESSAGES = "0";
  env.KAIJIBOT_CACHE_TRACE_PROMPT = "0";
  if (params.debugContext) {
    env.KAIJIBOT_DEBUG_CONTEXT = "1";
  }
  return env;
}

type GatewayProcess = ChildProcessByStdio<null, Readable, Readable>;

function waitForPort(params: {
  proc: GatewayProcess;
  port: number;
  timeoutMs: number;
}): Promise<void> {
  const deadline = Date.now() + params.timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = (): void => {
      if (params.proc.exitCode !== null) {
        reject(new Error(`gateway exited before listening (code ${String(params.proc.exitCode)})`));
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

export async function startEvalGateway(params: {
  repoRoot: string;
  spec: EvalGatewaySpec;
  token: string;
  logPath: string;
  /** File URL of `tripwire-preload.mjs`. */
  tripwire: string;
  realStateDir: string;
  directHosts?: readonly string[];
  debugContext: boolean;
  timeoutMs: number;
}): Promise<EvalGateway> {
  const launcher = path.join(params.repoRoot, "kaijibot.mjs");
  if (!fs.existsSync(path.join(params.repoRoot, "dist", "entry.js"))) {
    throw new Error("dist/entry.js is missing; run pnpm build first");
  }
  if (!fs.existsSync(launcher)) {
    throw new Error(`${launcher} is missing`);
  }
  fs.mkdirSync(path.dirname(params.logPath), { recursive: true });
  const logStream = fs.createWriteStream(params.logPath, { flags: "a" });
  const tail: string[] = [];
  const keyLines: KeyLine[] = [];
  const onLine = (line: string): void => {
    logStream.write(`${line}\n`);
    tail.push(line);
    if (tail.length > 60) {
      tail.shift();
    }
    if (KEY_LINE.test(line) && keyLines.length < KEY_LINES_MAX) {
      keyLines.push({ at: Date.now(), line });
    }
  };
  const proc: GatewayProcess = spawn(
    nodeBinary(),
    [launcher, "gateway", "--port", String(params.spec.port), "--bind", "loopback", "--verbose"],
    {
      cwd: params.repoRoot,
      env: evalGatewayEnv({
        spec: params.spec,
        token: params.token,
        tripwire: params.tripwire,
        realStateDir: params.realStateDir,
        directHosts: params.directHosts,
        debugContext: params.debugContext,
      }),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  for (const stream of [proc.stdout, proc.stderr]) {
    stream.setEncoding("utf8");
    createInterface({ input: stream }).on("line", onLine);
  }
  proc.once("exit", () => {
    onLine(`[eval] gateway process exited with code ${String(proc.exitCode)}`);
    logStream.end();
  });
  try {
    await waitForPort({ proc, port: params.spec.port, timeoutMs: params.timeoutMs });
  } catch (error) {
    proc.kill("SIGKILL");
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${tail.join("\n")}`,
      { cause: error },
    );
  }
  if (proc.pid === undefined) {
    proc.kill("SIGKILL");
    throw new Error("gateway has no pid");
  }
  const findRunLine = (runId: string, phase: "start" | "done"): KeyLine | null => {
    const pattern = new RegExp(`embedded run ${phase}: runId=${runId} `);
    const index =
      phase === "start"
        ? keyLines.findIndex((entry) => pattern.test(entry.line))
        : keyLines.findLastIndex((entry) => pattern.test(entry.line));
    return keyLines[index] ?? null;
  };
  return {
    spec: params.spec,
    pid: proc.pid,
    logPath: params.logPath,
    keyLines,
    linesWith: (needle) =>
      keyLines.filter((entry) => entry.line.includes(needle)).map((e) => e.line),
    runLineAt: (runId, phase) => findRunLine(runId, phase)?.at ?? null,
    runDurationMs: (runId) => {
      const entry = findRunLine(runId, "done");
      const match = entry === null ? null : /durationMs=(\d+)/.exec(entry.line);
      return match === null ? null : Number(match[1]);
    },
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

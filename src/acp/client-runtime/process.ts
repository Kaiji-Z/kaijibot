import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import type { Client } from "@agentclientprotocol/sdk";
import { AcpClientError } from "./errors.ts";
import type { AcpPeerLimits } from "./limits.ts";
import { createAcpPeer } from "./peer.ts";
import type { AcpPeer } from "./peer.ts";

export type AcpAgentExit = { code: number | null; signal: NodeJS.Signals | null };

export type AcpAgentProcess = {
  readonly pid: number | undefined;
  readonly peer: AcpPeer;
  readonly exited: Promise<AcpAgentExit>;
  /** The last of the agent's stderr, for a diagnosis when it refuses to start. */
  stderrTail(): string;
  /** Ends stdin, waits a moment for the agent to leave on its own, then makes it. */
  close(): Promise<void>;
};

export type SpawnAcpAgentInput = {
  command: string;
  args?: string[];
  cwd?: string;
  /** Added over the current environment. */
  env?: Record<string, string>;
  /** Removed from the current environment. */
  envRemove?: readonly string[];
  client: Client;
  limits: AcpPeerLimits;
  /** How long the agent gets to leave on its own after stdin ends, before it is sent SIGTERM. */
  exitGraceMs?: number;
};

/** One spawned agent process per connection, as Orca runs vendor CLIs: nothing of one chat is shared with another. */
export function spawnAcpAgent(input: SpawnAcpAgentInput): AcpAgentProcess {
  const env: Record<string, string> = {};
  const removed = new Set(input.envRemove ?? []);
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !removed.has(key)) {
      env[key] = value;
    }
  }
  Object.assign(env, input.env ?? {});
  for (const key of removed) {
    delete env[key];
  }

  const child = spawn(input.command, input.args ?? [], {
    cwd: input.cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text: string) => {
    stderr = (stderr + text).slice(-8192);
  });
  // A process that leaves early closes its pipes; the failure surfaces through the connection, not here.
  child.stdin.on("error", () => {});
  child.stdout.on("error", () => {});
  child.stderr.on("error", () => {});

  const peer = createAcpPeer(
    {
      readable: Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      writable: Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    },
    input.client,
    input.limits,
  );

  let exitedResolve: ((exit: AcpAgentExit) => void) | undefined;
  const exited = new Promise<AcpAgentExit>((resolve) => {
    exitedResolve = resolve;
  });
  let hasExited = false;
  child.once("exit", (code, signal) => {
    hasExited = true;
    exitedResolve?.({ code, signal });
  });
  child.once("error", (error) => {
    peer.close(spawnFailure(error, input.command));
    if (!hasExited) {
      hasExited = true;
      exitedResolve?.({ code: null, signal: null });
    }
  });

  const kill = (signal: NodeJS.Signals): void => {
    if (!hasExited) {
      child.kill(signal);
    }
  };

  return {
    pid: child.pid,
    peer,
    exited,
    stderrTail: () => stderr,
    async close() {
      peer.close();
      child.stdin.end();
      if (await raceExit(exited, input.exitGraceMs ?? 1_500)) {
        return;
      }
      kill("SIGTERM");
      if (await raceExit(exited, 2_000)) {
        return;
      }
      kill("SIGKILL");
      await exited;
    },
  };
}

/** True once the process has exited; false when `ms` passes first. The timer leaves with the race. */
function raceExit(exited: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void exited.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

/** The failure a request sees when the agent process could not be started at all. */
export function spawnFailure(error: NodeJS.ErrnoException, command: string): AcpClientError {
  return new AcpClientError(
    "connection_closed",
    `ACP agent ${command} could not be started: ${error.message}`,
    {
      cause: error,
    },
  );
}

import { spawn } from "node:child_process";
import { AGY_CLI_DISABLE_AUTO_UPDATE_ENV } from "./launch.ts";

/**
 * The vendor's own sign-in, run for the user: `agy login --no-browser` prints
 * a Google sign-in link, then waits on stdin for the authorization code (or
 * the whole callback URL). The link is shown in the chat and the code comes
 * back through the chat; agy writes its own credentials in its own home —
 * nothing of the kind is read or written here.
 */

/** One running `agy login`, with what it has said and what it is waiting for. */
export type AntigravityLoginProcess = {
  /** A line for agy's stdin (the code). */
  write(text: string): void;
  closeStdin(): void;
  kill(): void;
  /** Called with each chunk agy prints from now on (stdout and stderr alike). */
  onOutput(listener: (chunk: string) => void): void;
  /** Resolves when agy ends; `code` null when it could not run or was killed. */
  exited: Promise<{ code: number | null; stdout: string; stderr: string }>;
};

export type AntigravitySpawnLogin = (input: {
  command: string;
}) => Promise<AntigravityLoginProcess> | AntigravityLoginProcess;

/** The sign-in link in what agy printed, when it has printed one. */
export function findSignInLink(text: string): string | undefined {
  return /https:\/\/[^\s"'<>]+/u.exec(text)?.[0];
}

export function spawnAgyLogin(deps: {
  command: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}): AntigravityLoginProcess {
  const child = spawn(deps.command, ["login", "--no-browser"], {
    cwd: deps.cwd ?? process.cwd(),
    env: { ...(deps.env ?? process.env), [AGY_CLI_DISABLE_AUTO_UPDATE_ENV]: "true" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  const listeners: Array<(chunk: string) => void> = [];
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
    for (const listener of listeners) {
      listener(chunk);
    }
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
    for (const listener of listeners) {
      listener(chunk);
    }
  });
  const exited = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    child.once("error", (error) => {
      stderr += `\n[kaijibot] agy login could not be run: ${error.message}`;
      resolve({ code: null, stdout, stderr });
    });
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
  return {
    write: (text) => {
      child.stdin.write(text);
    },
    closeStdin: () => {
      child.stdin.end();
    },
    kill: () => {
      child.kill("SIGKILL");
    },
    onOutput: (listener) => {
      listeners.push(listener);
    },
    exited,
  };
}

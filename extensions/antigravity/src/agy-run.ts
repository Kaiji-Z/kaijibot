import { spawn } from "node:child_process";
import { AGY_CLI_DISABLE_AUTO_UPDATE_ENV } from "./launch.ts";
import { AGY_PROBE_TIMEOUT_MS } from "./probe.ts";
import type { AntigravityRun, AntigravityRunResult } from "./probe.ts";

/**
 * Runs agy once for a question and collects its answer, the way Orca runs its
 * status commands: the same environment the sessions get, a ceiling on the
 * wait, and a plain reason when it could not run.
 */
export function createSpawnAgyRun(deps: {
  command: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}): AntigravityRun {
  const timeoutMs = deps.timeoutMs ?? AGY_PROBE_TIMEOUT_MS;
  return async (args) => {
    const child = spawn(deps.command, args, {
      cwd: deps.cwd ?? process.cwd(),
      env: { ...(deps.env ?? process.env), [AGY_CLI_DISABLE_AUTO_UPDATE_ENV]: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (stdout += chunk));
    child.stderr.on("data", (chunk: string) => (stderr += chunk));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      stderr += `\n[kaijibot] agy ${args.join(" ")} did not answer within ${timeoutMs} ms.`;
    }, timeoutMs);
    const result = await new Promise<AntigravityRunResult>((resolve) => {
      child.once("error", (error) => {
        resolve({ code: null, stdout, stderr, error: `agy could not be run: ${error.message}` });
      });
      child.once("close", (code) => resolve({ code, stdout, stderr }));
    }).finally(() => clearTimeout(timer));
    return result;
  };
}

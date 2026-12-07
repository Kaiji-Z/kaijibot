import { spawnSync } from "node:child_process";
import fsSync from "node:fs";
import { gatewayPortCommandLineRegexSource, isGatewayPort } from "./gateway-port-pattern.js";
import { isGatewayArgv, parseProcCmdline } from "./gateway-process-argv.js";
import { findGatewayPidsOnPortSync as findUnixGatewayPidsOnPortSync } from "./restart-stale-pids.js";
import {
  readWindowsListeningPidsOnPortSync,
  readWindowsProcessArgsSync,
} from "./windows-port-pids.js";

/**
 * Windows only: the processes of the gateways started for `port`, those still booting included.
 * A gateway has no listener until it is up (minutes on a slow machine), so "what listens on the
 * port" does not find a second one that is about to take it. The calling process is left out: a
 * CLI invoked as `gateway ... --port <n>` matches the same pattern. Empty off Windows, for a
 * port that is not one, and when the processes cannot be listed.
 */
export function findGatewayPidsByPortSync(port: number, timeoutMs = 5_000): number[] {
  if (process.platform !== "win32" || !isGatewayPort(port)) {
    return [];
  }
  const ps = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      [
        "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\"",
        `Where-Object { $_.CommandLine -match '${gatewayPortCommandLineRegexSource(port)}' }`,
        "ForEach-Object { $_.ProcessId }",
      ].join(" | "),
    ],
    { encoding: "utf8", timeout: timeoutMs, windowsHide: true },
  );
  if (ps.error || ps.status !== 0) {
    return [];
  }
  const pids = new Set<number>();
  for (const line of ps.stdout.split(/\r?\n/)) {
    const pid = Number.parseInt(line.trim(), 10);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      pids.add(pid);
    }
  }
  return [...pids];
}

export function readGatewayProcessArgsSync(pid: number): string[] | null {
  if (process.platform === "linux" || process.platform === "android") {
    try {
      return parseProcCmdline(fsSync.readFileSync(`/proc/${pid}/cmdline`, "utf8"));
    } catch {
      return null;
    }
  }
  if (process.platform === "darwin") {
    const ps = spawnSync("ps", ["-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 1000,
    });
    if (ps.error || ps.status !== 0) {
      return null;
    }
    const command = ps.stdout.trim();
    return command ? command.split(/\s+/) : null;
  }
  if (process.platform === "win32") {
    return readWindowsProcessArgsSync(pid);
  }
  return null;
}

export function signalVerifiedGatewayPidSync(pid: number, signal: "SIGTERM" | "SIGUSR1"): void {
  const args = readGatewayProcessArgsSync(pid);
  if (!args || !isGatewayArgv(args, { allowGatewayBinary: true })) {
    throw new Error(`refusing to signal non-gateway process pid ${pid}`);
  }
  process.kill(pid, signal);
}

export function findVerifiedGatewayListenerPidsOnPortSync(port: number): number[] {
  const rawPids =
    process.platform === "win32"
      ? readWindowsListeningPidsOnPortSync(port)
      : findUnixGatewayPidsOnPortSync(port);

  let pids = Array.from(new Set(rawPids))
    .filter((pid): pid is number => Number.isFinite(pid) && pid > 0 && pid !== process.pid)
    .filter((pid) => {
      const args = readGatewayProcessArgsSync(pid);
      return args != null && isGatewayArgv(args, { allowGatewayBinary: true });
    });

  if (pids.length === 0 && process.platform === "android") {
    pids = findGatewayPidsViaProcScan();
  }

  return pids;
}

function findGatewayPidsViaProcScan(): number[] {
  let entries: string[];
  try {
    entries = fsSync.readdirSync("/proc");
  } catch {
    return [];
  }
  return entries
    .filter((entry) => /^\d+$/.test(entry))
    .map((entry) => Number(entry))
    .filter((pid) => pid > 0 && pid !== process.pid)
    .filter((pid) => {
      const args = readGatewayProcessArgsSync(pid);
      return args != null && isGatewayArgv(args, { allowGatewayBinary: true });
    });
}

export function formatGatewayPidList(pids: number[]): string {
  return pids.join(", ");
}

import { spawn, spawnSync } from "node:child_process";
import type { GatewayGracefulStopOutcome } from "../../infra/gateway-graceful-stop-client.js";
import { isGatewayArgv, parseWindowsCmdline } from "../../infra/gateway-process-argv.js";
import { isPidAlive, terminateWindowsProcessTree } from "../../infra/windows-process-tree.js";

export { isPidAlive };

// Unmanaged gateway on Windows (no Scheduled Task: started with `kaijibot gateway` from a
// terminal, or left without a task after a failed install). POSIX restarts such a process
// with SIGUSR1; Node on Windows throws ERR_UNKNOWN_SIGNAL for anything but SIGTERM/SIGINT,
// and both are hard kills. So the restart here is explicit: the gateway is first asked to
// drain and exit by itself, then the verified process tree is stopped, the port is waited
// for, and a detached replacement is started with the same command line.

const PORT_RELEASE_TIMEOUT_MS = 5_000;
const PORT_RELEASE_POLL_MS = 250;
const PROCESS_CHAIN_TIMEOUT_MS = 8_000;
const PROCESS_CHAIN_LIMIT = 8;

export type WindowsProcessChainEntry = {
  pid: number;
  parentPid: number | null;
  argv: string[] | null;
};

export type UnmanagedWindowsDeps = {
  readProcessChain: (pid: number) => WindowsProcessChainEntry[] | null;
  terminateTree: (pid: number) => Promise<void>;
  isAlive: (pid: number) => boolean;
  waitForPortFree: (port: number, timeoutMs: number) => Promise<boolean>;
  launchDetached: (argv: string[], env: NodeJS.ProcessEnv) => number | null;
  /**
   * Asks the gateway to drain and exit by itself; without it the tree is terminated outright.
   * `isProcessAlive` covers the whole tree, so that the request cannot report success while
   * the launcher is still leaving.
   */
  requestGracefulStop?: (params: {
    port: number;
    isProcessAlive: () => boolean;
  }) => Promise<GatewayGracefulStopOutcome>;
};

export type UnmanagedWindowsStopOutcome = {
  stopped: boolean;
  portFree: boolean;
  message: string;
};

export type UnmanagedWindowsRestartOutcome =
  | { outcome: "restarted"; message: string; newPid: number | null }
  | { outcome: "failed"; message: string };

// `pid<TAB>parentPid<TAB>commandLine`, listener first, then its ancestors.
export function parseWindowsProcessChainOutput(raw: string): WindowsProcessChainEntry[] {
  const chain: WindowsProcessChainEntry[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const [pidRaw, parentRaw, commandLine] = line.split("\t");
    const pid = Number.parseInt(pidRaw ?? "", 10);
    const parentRawValue = parentRaw?.trim();
    const parentPid =
      parentRawValue && /^\d+$/.test(parentRawValue) ? Number.parseInt(parentRawValue, 10) : null;
    if (!Number.isFinite(pid) || pid <= 0) {
      continue;
    }
    const argv =
      commandLine != null && commandLine.trim() ? parseWindowsCmdline(commandLine) : null;
    chain.push({ pid, parentPid, argv });
  }
  return chain;
}

// The listener is the last link of the chain the CLI started (`node kaijibot.mjs gateway`
// respawns once into `kaijibot-gateway`), so stopping has to start at the top-most kaijibot
// process. Only verified gateway argvs are followed: a parent pid is not proof of identity.
export function resolveGatewayTreeRoot(
  chain: WindowsProcessChainEntry[],
): WindowsProcessChainEntry | null {
  const listener = chain[0];
  if (!listener) {
    return null;
  }
  let root = listener;
  for (let index = 1; index < chain.length; index += 1) {
    const entry = chain[index];
    if (entry === undefined || entry.pid !== chain[index - 1]?.parentPid) {
      break;
    }
    if (!entry.argv || !isGatewayArgv(entry.argv, { allowGatewayBinary: true })) {
      break;
    }
    root = entry;
  }
  return root;
}

// Reuse the command line the user started, with the port made explicit: the respawned
// gateway child drops `--port` from its argv and takes the port from the environment.
export function buildGatewayRelaunchArgv(
  root: WindowsProcessChainEntry,
  port: number,
): string[] | null {
  const argv = root.argv;
  if (!argv || argv.length < 2) {
    return null;
  }
  const args = argv.slice(1);
  const portIndex = args.indexOf("--port");
  if (portIndex >= 0) {
    args[portIndex + 1] = String(port);
    return [argv[0] as string, ...args];
  }
  const inlinePortIndex = args.findIndex((arg) => arg.startsWith("--port="));
  if (inlinePortIndex >= 0) {
    args[inlinePortIndex] = `--port=${port}`;
    return [argv[0] as string, ...args];
  }
  return [argv[0] as string, ...args, "--port", String(port)];
}

export function readWindowsProcessChainSync(
  pid: number,
  timeoutMs: number = PROCESS_CHAIN_TIMEOUT_MS,
): WindowsProcessChainEntry[] | null {
  if (process.platform !== "win32") {
    return null;
  }
  const script = [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}"`,
    "$guard = 0",
    "while ($p -and $guard -lt " +
      PROCESS_CHAIN_LIMIT +
      ') { Write-Output ("{0}`t{1}`t{2}" -f $p.ProcessId, $p.ParentProcessId, $p.CommandLine); ' +
      "$parentId = $p.ParentProcessId; if (-not $parentId -or $parentId -le 0) { break }; " +
      '$p = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $parentId); $guard++ }',
  ].join("\r\n");
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    { encoding: "utf8", timeout: timeoutMs, windowsHide: true },
  );
  if (result.error || result.status !== 0) {
    return null;
  }
  return parseWindowsProcessChainOutput(result.stdout);
}

async function waitForPortFreeWindows(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const netstat = spawnSync("netstat", ["-ano", "-p", "tcp"], {
      encoding: "utf8",
      timeout: 5_000,
      windowsHide: true,
    });
    const busy = (netstat.stdout ?? "")
      .split(/\r?\n/)
      .some((line) =>
        new RegExp(`^\\s*TCP\\s+\\S+:${port}\\s+\\S+\\s+LISTENING\\s+\\d+\\s*$`, "i").test(line),
      );
    if (!busy) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, PORT_RELEASE_POLL_MS));
  }
  return false;
}

// Supervisor markers belong to a registered task; the replacement is unmanaged.
const SUPERVISOR_MARKER_KEYS = new Set([
  "KAIJIBOT_WINDOWS_TASK_NAME",
  "KAIJIBOT_SERVICE_MARKER",
  "KAIJIBOT_SERVICE_KIND",
]);

export function launchDetachedWindowsProcess(
  argv: string[],
  rawEnv: NodeJS.ProcessEnv,
): number | null {
  const env = Object.fromEntries(
    Object.entries(rawEnv).filter(([key]) => !SUPERVISOR_MARKER_KEYS.has(key)),
  );
  try {
    const child = spawn(argv[0] as string, argv.slice(1), {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env,
    });
    // A spawn failure (ENOENT) is reported asynchronously; the restart result says "started"
    // only for a pid, so the error event must not crash the CLI.
    child.on("error", () => {});
    child.unref();
    return child.pid ?? null;
  } catch {
    return null;
  }
}

function defaultDeps(): UnmanagedWindowsDeps {
  return {
    readProcessChain: (pid) => readWindowsProcessChainSync(pid),
    terminateTree: async (pid) => await terminateWindowsProcessTree(pid),
    isAlive: isPidAlive,
    waitForPortFree: async (port, timeoutMs) => await waitForPortFreeWindows(port, timeoutMs),
    launchDetached: (argv, env) => launchDetachedWindowsProcess(argv, env),
  };
}

function describePids(chain: WindowsProcessChainEntry[], root: WindowsProcessChainEntry): string {
  const pids = new Set<number>(
    [chain[0]?.pid, root.pid].filter((pid): pid is number => pid != null),
  );
  return [...pids].join(", ");
}

function resolveChain(deps: UnmanagedWindowsDeps, pid: number): WindowsProcessChainEntry[] {
  return deps.readProcessChain(pid) ?? [{ pid, parentPid: null, argv: null }];
}

function isTreeAlive(
  deps: UnmanagedWindowsDeps,
  params: { pid: number; root: WindowsProcessChainEntry },
): boolean {
  return deps.isAlive(params.pid) || deps.isAlive(params.root.pid);
}

// Stops the gateway by request when it answers one, and by terminating the verified tree
// otherwise (an older gateway, a missing token, one that kept running past its budget).
// `byRequest` is true only once the gateway is gone and nothing had to be killed.
async function stopGatewayTree(
  deps: UnmanagedWindowsDeps,
  params: { pid: number; port: number; root: WindowsProcessChainEntry },
): Promise<{ stopped: boolean; byRequest: boolean }> {
  const outcome = deps.requestGracefulStop
    ? await deps
        .requestGracefulStop({
          port: params.port,
          isProcessAlive: () => isTreeAlive(deps, params),
        })
        .catch(() => null)
    : null;
  // The request is answered over the network; the processes are what gets terminated below.
  if (outcome?.kind === "stopped" && !isTreeAlive(deps, params)) {
    return { stopped: true, byRequest: true };
  }
  await deps.terminateTree(params.root.pid);
  return { stopped: !isTreeAlive(deps, params), byRequest: false };
}

function describeStop(params: { port: number; pids: string }, byRequest: boolean): string {
  return byRequest
    ? `Gateway on port ${params.port} drained and stopped by itself (pids ${params.pids}); no process was killed.`
    : `Stopped unmanaged gateway process tree on port ${params.port}: ${params.pids}.`;
}

export async function stopUnmanagedWindowsGateway(
  params: { pid: number; port: number },
  deps: Partial<UnmanagedWindowsDeps> = {},
): Promise<UnmanagedWindowsStopOutcome> {
  const resolved = { ...defaultDeps(), ...deps };
  const chain = resolveChain(resolved, params.pid);
  const root = resolveGatewayTreeRoot(chain) ?? (chain[0] as WindowsProcessChainEntry);
  const pids = describePids(chain, root);
  const stop = await stopGatewayTree(resolved, { ...params, root });
  if (!stop.stopped) {
    return {
      stopped: false,
      portFree: false,
      message: `Could not stop the unmanaged gateway process tree on port ${params.port} (pids ${pids}).`,
    };
  }
  const portFree = await resolved.waitForPortFree(params.port, PORT_RELEASE_TIMEOUT_MS);
  const stoppedMessage = describeStop({ port: params.port, pids }, stop.byRequest);
  return {
    stopped: true,
    portFree,
    message: portFree
      ? stoppedMessage
      : `${stoppedMessage} Port ${params.port} is still busy with another process.`,
  };
}

export async function restartUnmanagedWindowsGateway(
  params: { pid: number; port: number },
  deps: Partial<UnmanagedWindowsDeps> = {},
): Promise<UnmanagedWindowsRestartOutcome> {
  const resolved = { ...defaultDeps(), ...deps };
  const chain = resolveChain(resolved, params.pid);
  const root = resolveGatewayTreeRoot(chain) ?? (chain[0] as WindowsProcessChainEntry);
  const pids = describePids(chain, root);
  const relaunchArgv =
    (root.argv ? buildGatewayRelaunchArgv(root, params.port) : null) ??
    (process.argv[1]
      ? [process.execPath, process.argv[1], "gateway", "--port", String(params.port)]
      : null);
  if (!relaunchArgv) {
    return {
      outcome: "failed",
      message: `Could not determine how the unmanaged gateway on port ${params.port} was started; restart it with \`kaijibot gateway\`.`,
    };
  }
  const stop = await stopGatewayTree(resolved, { ...params, root });
  if (!stop.stopped) {
    return {
      outcome: "failed",
      message: `Could not stop the unmanaged gateway process tree on port ${params.port} (pids ${pids}); the old process is left running.`,
    };
  }
  if (!(await resolved.waitForPortFree(params.port, PORT_RELEASE_TIMEOUT_MS))) {
    return {
      outcome: "failed",
      message: `The unmanaged gateway process tree on port ${params.port} stopped, but the port is still busy; not starting a second gateway.`,
    };
  }
  const newPid = resolved.launchDetached(relaunchArgv, process.env);
  const manualCommand = `\`kaijibot gateway --port ${params.port}\``;
  if (newPid == null) {
    return {
      outcome: "failed",
      message: stop.byRequest
        ? `${describeStop({ port: params.port, pids }, true)} A new gateway could not be started; run ${manualCommand}.`
        : `Stopped the unmanaged gateway process tree on port ${params.port} (pids ${pids}) but could not start a new gateway; run ${manualCommand}.`,
    };
  }
  return {
    outcome: "restarted",
    newPid,
    message: stop.byRequest
      ? `${describeStop({ port: params.port, pids }, true)} A new gateway is starting in the background (pid ${newPid}). It is no longer attached to the terminal that started it.`
      : `Stopped the unmanaged gateway process tree on port ${params.port} (pids ${pids}) and started a new gateway in the background (pid ${newPid}). It is no longer attached to the terminal that started it.`,
  };
}

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { isGatewayArgv } from "../infra/gateway-process-argv.js";
import { findVerifiedGatewayListenerPidsOnPortSync } from "../infra/gateway-processes.js";
import { inspectPortUsage } from "../infra/ports.js";
import { terminateWindowsProcessTree } from "../infra/windows-process-tree.js";
import { killProcessTree } from "../process/kill-tree.js";
import {
  normalizeLowercaseStringOrEmpty,
  normalizeOptionalString,
} from "../shared/string-coerce.js";
import { sleep } from "../utils.js";
import { parseCmdScriptCommandLine, quoteCmdScriptArg } from "./cmd-argv.js";
import { assertNoCmdLineBreak, parseCmdSetAssignment, renderCmdSetAssignment } from "./cmd-set.js";
import {
  resolveGatewayServiceDescription,
  resolveGatewayWatchdogTaskName,
  resolveGatewayWindowsTaskName,
} from "./constants.js";
import { formatLine, writeFormattedLines } from "./output.js";
import { resolveGatewayStateDir } from "./paths.js";
import { parseKeyValueOutput } from "./runtime-parse.js";
import { execSchtasks } from "./schtasks-exec.js";
import {
  registerScheduledTaskViaPowerShell,
  updateScheduledTaskActionViaPowerShell,
  updateScheduledTaskSettingsViaPowerShell,
} from "./schtasks-powershell.js";
import type { GatewayServiceRuntime } from "./service-runtime.js";
import type {
  GatewayServiceCommandConfig,
  GatewayServiceControlArgs,
  GatewayServiceEnv,
  GatewayServiceEnvArgs,
  GatewayServiceInstallArgs,
  GatewayServiceManageArgs,
  GatewayServiceRenderArgs,
  GatewayServiceRestartResult,
} from "./service-types.js";
import { resolveTaskScriptPath } from "./task-script-path.js";
import { isWindowsServiceLegacyMode } from "./windows-service-legacy.js";

function resolveTaskName(env: GatewayServiceEnv): string {
  const override = env.KAIJIBOT_WINDOWS_TASK_NAME?.trim();
  if (override) {
    return override;
  }
  return resolveGatewayWindowsTaskName(env.KAIJIBOT_PROFILE);
}

export { resolveTaskScriptPath } from "./task-script-path.js";

function shouldFallbackToStartupEntry(params: { code: number; detail: string }): boolean {
  return (
    /access is denied/i.test(params.detail) ||
    params.code === 124 ||
    /schtasks timed out/i.test(params.detail) ||
    /schtasks produced no output/i.test(params.detail)
  );
}

function resolveWindowsStartupDir(env: GatewayServiceEnv): string {
  const appData = env.APPDATA?.trim();
  if (appData) {
    return path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  }
  const home = env.USERPROFILE?.trim() || env.HOME?.trim();
  if (!home) {
    throw new Error("Windows startup folder unavailable: APPDATA/USERPROFILE not set");
  }
  return path.join(
    home,
    "AppData",
    "Roaming",
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    "Startup",
  );
}

function sanitizeWindowsFilename(value: string): string {
  return value.replace(/[<>:"/\\|?*]/g, "_").replace(/\p{Cc}/gu, "_");
}

function resolveStartupEntryPath(env: GatewayServiceEnv): string {
  const taskName = resolveTaskName(env);
  return path.join(resolveWindowsStartupDir(env), `${sanitizeWindowsFilename(taskName)}.cmd`);
}

// `/TR` is parsed by schtasks itself, while the generated `gateway.cmd` line is parsed by cmd.exe.
// Keep their quoting strategies separate so each parser gets the encoding it expects.
function quoteSchtasksArg(value: string): string {
  if (!/[ \t"]/g.test(value)) {
    return value;
  }
  return `"${value.replace(/"/g, '\\"')}"`;
}

function resolveTaskUser(env: GatewayServiceEnv): string | null {
  const username = env.USERNAME || env.USER || env.LOGNAME;
  if (!username) {
    return null;
  }
  if (username.includes("\\")) {
    return username;
  }
  const domain = env.USERDOMAIN;
  if (domain) {
    return `${domain}\\${username}`;
  }
  return username;
}

export async function readScheduledTaskCommand(
  env: GatewayServiceEnv,
): Promise<GatewayServiceCommandConfig | null> {
  const scriptPath = resolveTaskScriptPath(env);
  try {
    const content = await fs.readFile(scriptPath, "utf8");
    let workingDirectory = "";
    let commandLine = "";
    const environment: Record<string, string> = {};
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        continue;
      }
      const lower = normalizeLowercaseStringOrEmpty(line);
      if (line.startsWith("@echo")) {
        continue;
      }
      if (lower.startsWith("rem ")) {
        continue;
      }
      if (lower.startsWith("set ")) {
        const assignment = parseCmdSetAssignment(line.slice(4));
        if (assignment) {
          environment[assignment.key] = assignment.value;
        }
        continue;
      }
      if (lower.startsWith("cd /d ")) {
        workingDirectory = line.slice("cd /d ".length).trim().replace(/^"|"$/g, "");
        continue;
      }
      commandLine = line;
      break;
    }
    if (!commandLine) {
      return null;
    }
    return {
      programArguments: parseCmdScriptCommandLine(commandLine),
      ...(workingDirectory ? { workingDirectory } : {}),
      ...(Object.keys(environment).length > 0 ? { environment } : {}),
      sourcePath: scriptPath,
    };
  } catch {
    return null;
  }
}

// The task script is the environment the Scheduled Task starts the gateway with, so the
// credentials in it are the ones that gateway answers to, whether or not the shell has them.
export async function readScheduledTaskGatewayAuth(
  env: GatewayServiceEnv,
): Promise<{ token?: string; password?: string } | undefined> {
  const command = await readScheduledTaskCommand(env).catch(() => null);
  const token = normalizeOptionalString(command?.environment?.KAIJIBOT_GATEWAY_TOKEN);
  const password = normalizeOptionalString(command?.environment?.KAIJIBOT_GATEWAY_PASSWORD);
  return token || password ? { token, password } : undefined;
}

export type ScheduledTaskInfo = {
  status?: string;
  lastRunTime?: string;
  lastRunResult?: string;
};

function hasListenerPid<T extends { pid?: number | null }>(
  listener: T,
): listener is T & { pid: number } {
  return typeof listener.pid === "number";
}

// `schtasks /Query /V /FO LIST` is localized with the Windows display language. Only the
// Last Result value is numeric on every locale, so it is the primary signal.
const STATUS_LABELS = ["status", "模式", "状态"] as const;
const LAST_RUN_TIME_LABELS = ["last run time", "上次运行时间"] as const;
// Some Windows locales/versions emit "Last Result" instead of "Last Run Result".
// Accept both so gateway status is not falsely reported as "unknown" (#47726).
const LAST_RUN_RESULT_LABELS = ["last run result", "last result", "上次结果"] as const;
// Status values that mean "running" on the locales whose labels are recognized above.
const RUNNING_STATUS_VALUES = new Set(["running", "正在运行", "正在執行"]);
// Decimal (also negative, because HRESULT-style results are printed signed) or 0x-hex.
const NUMERIC_RESULT_RE = /^(?:0x[0-9a-fA-F]+|-?\d+)$/;

function pickLabeledValue(
  entries: Record<string, string>,
  labels: readonly string[],
): string | undefined {
  for (const label of labels) {
    const value = entries[label];
    if (value) {
      return value;
    }
  }
  return undefined;
}

// Locale-independent fallback: in the verbose listing the only field whose value is a bare
// number is the task's last result, so it can be found without knowing its label.
function findUnlabeledResultCode(output: string): string | undefined {
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    const separatorIndex = line.indexOf(":");
    if (separatorIndex <= 0) {
      continue;
    }
    const value = line.slice(separatorIndex + 1).trim();
    if (NUMERIC_RESULT_RE.test(value)) {
      return value;
    }
  }
  return undefined;
}

export function parseSchtasksQuery(output: string): ScheduledTaskInfo {
  const entries = parseKeyValueOutput(output, ":");
  const info: ScheduledTaskInfo = {};
  const status = pickLabeledValue(entries, STATUS_LABELS);
  if (status) {
    info.status = status;
  }
  const lastRunTime = pickLabeledValue(entries, LAST_RUN_TIME_LABELS);
  if (lastRunTime) {
    info.lastRunTime = lastRunTime;
  }
  const lastRunResult =
    pickLabeledValue(entries, LAST_RUN_RESULT_LABELS) ?? findUnlabeledResultCode(output);
  if (lastRunResult) {
    info.lastRunResult = lastRunResult;
  }
  return info;
}

function normalizeTaskResultCode(value?: string): string | null {
  if (!value) {
    return null;
  }
  const raw = normalizeLowercaseStringOrEmpty(value);
  if (!raw) {
    return null;
  }

  if (/^0x[0-9a-f]+$/.test(raw)) {
    return `0x${raw.slice(2).replace(/^0+/, "") || "0"}`;
  }

  if (/^-?\d+$/.test(raw)) {
    const numeric = Number.parseInt(raw, 10);
    if (Number.isFinite(numeric)) {
      // Windows prints HRESULT-style results as signed 32-bit decimals (-2147020576 = 0x800710e0).
      const unsigned = numeric < 0 ? numeric + 0x1_0000_0000 : numeric;
      return `0x${unsigned.toString(16)}`;
    }
  }

  return null;
}

const RUNNING_RESULT_CODES = new Set(["0x41301"]);
// 0x800710E0: the scheduler ignored or refused a run request. `/Run` on a task that is
// already running leaves this value behind while the instance keeps running, so the
// status text decides; without a readable status it is neither running nor stopped.
// normalizeTaskResultCode keeps the full HRESULT, so the key is 0x800710e0 (not 0x710e0).
const REFUSED_RESULT_CODES = new Set(["0x800710e0"]);
const UNKNOWN_STATUS_DETAIL =
  "Task status is locale-dependent and no numeric Last Run Result was available.";
const REFUSED_RESULT_DETAIL =
  "Task Last Run Result=0x800710e0 (run request ignored or refused) with an unreadable status; treating as unknown.";

export function deriveScheduledTaskRuntimeStatus(parsed: ScheduledTaskInfo): {
  status: GatewayServiceRuntime["status"];
  detail?: string;
} {
  const normalizedResult = normalizeTaskResultCode(parsed.lastRunResult);
  const statusRunning = RUNNING_STATUS_VALUES.has(
    normalizeLowercaseStringOrEmpty(parsed.status?.trim()),
  );
  if (normalizedResult != null) {
    if (
      RUNNING_RESULT_CODES.has(normalizedResult) ||
      (REFUSED_RESULT_CODES.has(normalizedResult) && statusRunning)
    ) {
      return { status: "running" };
    }
    if (REFUSED_RESULT_CODES.has(normalizedResult)) {
      return { status: "unknown", detail: REFUSED_RESULT_DETAIL };
    }
    return {
      status: "stopped",
      detail: `Task Last Run Result=${parsed.lastRunResult}; treating as not running.`,
    };
  }
  if (parsed.status?.trim()) {
    return { status: "unknown", detail: UNKNOWN_STATUS_DETAIL };
  }
  return { status: "unknown" };
}

// `kaijibot update` refreshes the service after installing, so that a new version's task
// settings reach existing installs. When the files on disk are already the ones this version
// writes, that refresh has nothing left to do. The scheduler settings are not in those files;
// this revision is what says the definition on disk already has them. Bump it whenever
// refreshScheduledTaskSettingsBestEffort or the watchdog's expectations change: a script
// without the current line is refreshed in full, however identical the rest of it looks.
const SCHEDULED_TASK_REVISION = 1;

function buildTaskScript({
  description,
  programArguments,
  workingDirectory,
  environment,
}: GatewayServiceRenderArgs): string {
  const lines: string[] = ["@echo off"];
  const trimmedDescription = description?.trim();
  if (trimmedDescription) {
    assertNoCmdLineBreak(trimmedDescription, "Task description");
    lines.push(`rem ${trimmedDescription}`);
  }
  lines.push(`rem kaijibot-task-revision: ${SCHEDULED_TASK_REVISION}`);
  if (workingDirectory) {
    lines.push(`cd /d ${quoteCmdScriptArg(workingDirectory)}`);
  }
  if (environment) {
    for (const [key, value] of Object.entries(environment)) {
      if (!value) {
        continue;
      }
      if (key.toUpperCase() === "PATH") {
        continue;
      }
      lines.push(renderCmdSetAssignment(key, value));
    }
  }
  const command = programArguments.map(quoteCmdScriptArg).join(" ");
  lines.push(command);
  return `${lines.join("\r\n")}\r\n`;
}

function buildStartupLauncherScript(params: { description?: string; scriptPath: string }): string {
  const lines = ["@echo off"];
  const trimmedDescription = params.description?.trim();
  if (trimmedDescription) {
    assertNoCmdLineBreak(trimmedDescription, "Startup launcher description");
    lines.push(`rem ${trimmedDescription}`);
  }
  lines.push(`start "" /min cmd.exe /d /c ${quoteCmdScriptArg(params.scriptPath)}`);
  return `${lines.join("\r\n")}\r\n`;
}

async function assertSchtasksAvailable() {
  const res = await execSchtasks(["/Query"]);
  if (res.code === 0) {
    return;
  }
  const detail = res.stderr || res.stdout;
  throw new Error(`schtasks unavailable: ${detail || "unknown error"}`.trim());
}

async function isStartupEntryInstalled(env: GatewayServiceEnv): Promise<boolean> {
  try {
    await fs.access(resolveStartupEntryPath(env));
    return true;
  } catch {
    return false;
  }
}

async function isRegisteredScheduledTask(env: GatewayServiceEnv): Promise<boolean> {
  const taskName = resolveTaskName(env);
  const res = await execSchtasks(["/Query", "/TN", taskName]).catch(() => ({
    code: 1,
    stdout: "",
    stderr: "",
  }));
  return res.code === 0;
}

function launchFallbackTaskScript(scriptPath: string): void {
  const child = spawn("cmd.exe", ["/d", "/s", "/c", quoteCmdScriptArg(scriptPath)], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

function resolveConfiguredGatewayPort(env: GatewayServiceEnv): number | null {
  const raw = env.KAIJIBOT_GATEWAY_PORT?.trim();
  if (!raw) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parsePositivePort(raw: string | undefined): number | null {
  const value = raw?.trim();
  if (!value) {
    return null;
  }
  if (!/^\d+$/.test(value)) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 65535 ? parsed : null;
}

function parsePortFromProgramArguments(programArguments?: string[]): number | null {
  if (!programArguments?.length) {
    return null;
  }
  for (let i = 0; i < programArguments.length; i += 1) {
    const arg = programArguments[i];
    if (!arg) {
      continue;
    }
    const inlineMatch = arg.match(/^--port=(\d+)$/);
    if (inlineMatch) {
      return parsePositivePort(inlineMatch[1]);
    }
    if (arg === "--port") {
      return parsePositivePort(programArguments[i + 1]);
    }
  }
  return null;
}

async function resolveScheduledTaskPort(env: GatewayServiceEnv): Promise<number | null> {
  const command = await readScheduledTaskCommand(env).catch(() => null);
  return (
    parsePortFromProgramArguments(command?.programArguments) ??
    parsePositivePort(command?.environment?.KAIJIBOT_GATEWAY_PORT) ??
    resolveConfiguredGatewayPort(env)
  );
}

async function resolveScheduledTaskGatewayListenerPids(port: number): Promise<number[]> {
  const verified = findVerifiedGatewayListenerPidsOnPortSync(port);
  if (verified.length > 0) {
    return verified;
  }

  const diagnostics = await inspectPortUsage(port).catch(() => null);
  if (diagnostics?.status !== "busy") {
    return [];
  }

  const matchedGatewayPids = Array.from(
    new Set(
      diagnostics.listeners
        .filter(
          (listener) =>
            typeof listener.pid === "number" &&
            listener.commandLine &&
            isGatewayArgv(parseCmdScriptCommandLine(listener.commandLine), {
              allowGatewayBinary: true,
            }),
        )
        .map((listener) => listener.pid as number),
    ),
  );
  if (matchedGatewayPids.length > 0) {
    return matchedGatewayPids;
  }

  return Array.from(
    new Set(
      diagnostics.listeners
        .map((listener) => listener.pid)
        .filter((pid): pid is number => typeof pid === "number" && Number.isFinite(pid) && pid > 0),
    ),
  );
}

async function terminateScheduledTaskGatewayListeners(env: GatewayServiceEnv): Promise<number[]> {
  const port = await resolveScheduledTaskPort(env);
  if (!port) {
    return [];
  }
  const pids = await resolveScheduledTaskGatewayListenerPids(port);
  for (const pid of pids) {
    await terminateGatewayProcessTree(pid, 300);
  }
  return pids;
}

async function terminateGatewayProcessTree(pid: number, graceMs: number): Promise<void> {
  if (process.platform !== "win32") {
    killProcessTree(pid, { graceMs });
    return;
  }
  await terminateWindowsProcessTree(pid);
}

async function waitForGatewayPortRelease(port: number, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const diagnostics = await inspectPortUsage(port).catch(() => null);
    if (diagnostics?.status === "free") {
      return true;
    }
    await sleep(250);
  }
  return false;
}

async function terminateBusyPortListeners(port: number): Promise<number[]> {
  const diagnostics = await inspectPortUsage(port).catch(() => null);
  if (diagnostics?.status !== "busy") {
    return [];
  }
  const pids = Array.from(
    new Set(
      diagnostics.listeners
        .map((listener) => listener.pid)
        .filter((pid): pid is number => typeof pid === "number" && Number.isFinite(pid) && pid > 0),
    ),
  );
  for (const pid of pids) {
    await terminateGatewayProcessTree(pid, 300);
  }
  return pids;
}

async function resolveFallbackRuntime(env: GatewayServiceEnv): Promise<GatewayServiceRuntime> {
  const port = (await resolveScheduledTaskPort(env)) ?? resolveConfiguredGatewayPort(env);
  if (!port) {
    return {
      status: "unknown",
      detail: "Startup-folder login item installed; gateway port unknown.",
    };
  }
  const diagnostics = await inspectPortUsage(port).catch(() => null);
  if (!diagnostics) {
    return {
      status: "unknown",
      detail: `Startup-folder login item installed; could not inspect port ${port}.`,
    };
  }
  const listener = diagnostics.listeners.find(hasListenerPid);
  return {
    status: diagnostics.status === "busy" ? "running" : "stopped",
    ...(listener?.pid ? { pid: listener.pid } : {}),
    detail:
      diagnostics.status === "busy"
        ? `Startup-folder login item installed; listener detected on port ${port}.`
        : `Startup-folder login item installed; no listener detected on port ${port}.`,
  };
}

async function stopStartupEntry(
  env: GatewayServiceEnv,
  stdout: NodeJS.WritableStream,
): Promise<void> {
  const runtime = await resolveFallbackRuntime(env);
  if (typeof runtime.pid === "number" && runtime.pid > 0) {
    await terminateGatewayProcessTree(runtime.pid, 300);
  }
  stdout.write(`${formatLine("Stopped Windows login item", resolveTaskName(env))}\n`);
}

async function terminateInstalledStartupRuntime(env: GatewayServiceEnv): Promise<void> {
  if (!(await isStartupEntryInstalled(env))) {
    return;
  }
  const runtime = await resolveFallbackRuntime(env);
  if (typeof runtime.pid === "number" && runtime.pid > 0) {
    await terminateGatewayProcessTree(runtime.pid, 300);
  }
}

async function restartStartupEntry(
  env: GatewayServiceEnv,
  stdout: NodeJS.WritableStream,
): Promise<GatewayServiceRestartResult> {
  const runtime = await resolveFallbackRuntime(env);
  if (typeof runtime.pid === "number" && runtime.pid > 0) {
    await terminateGatewayProcessTree(runtime.pid, 300);
  }
  launchFallbackTaskScript(resolveTaskScriptPath(env));
  stdout.write(`${formatLine("Restarted Windows login item", resolveTaskName(env))}\n`);
  return { outcome: "completed" };
}

async function writeScheduledTaskScript({
  env,
  programArguments,
  workingDirectory,
  environment,
  description,
}: Omit<GatewayServiceInstallArgs, "stdout">): Promise<{
  scriptPath: string;
  taskDescription: string;
  /** True when the script on disk was already this one. */
  unchanged: boolean;
}> {
  await assertSchtasksAvailable();
  const scriptPath = resolveTaskScriptPath(env);
  await fs.mkdir(path.dirname(scriptPath), { recursive: true });
  const taskDescription = resolveGatewayServiceDescription({ env, environment, description });
  const script = buildTaskScript({
    description: taskDescription,
    programArguments,
    workingDirectory,
    environment,
  });
  const current = await fs.readFile(scriptPath, "utf8").catch(() => null);
  if (current !== script) {
    await fs.writeFile(scriptPath, script, "utf8");
  }
  return { scriptPath, taskDescription, unchanged: current === script };
}

export async function stageScheduledTask({
  stdout,
  ...args
}: GatewayServiceInstallArgs): Promise<{ scriptPath: string }> {
  const { scriptPath } = await writeScheduledTaskScript(args);
  writeFormattedLines(stdout, [{ label: "Staged task script", value: scriptPath }], {
    leadingBlankLine: true,
  });
  return { scriptPath };
}

async function updateExistingScheduledTask(params: {
  env: GatewayServiceEnv;
  stdout: NodeJS.WritableStream;
  taskName: string;
  quotedScript: string;
  scriptPath: string;
}): Promise<boolean> {
  if (!(await isRegisteredScheduledTask(params.env))) {
    return false;
  }
  let changed = false;
  // The PowerShell module reports "unsupported-platform" off Windows, so this is a no-op there.
  if (!isWindowsServiceLegacyMode()) {
    changed = (
      await updateScheduledTaskActionViaPowerShell({
        taskName: params.taskName,
        scriptPath: params.scriptPath,
      })
    ).ok;
    await refreshScheduledTaskSettingsBestEffort(params.taskName);
  }
  if (!changed) {
    // schtasks /Change prompts for the account password on an interactive task. execSchtasks
    // closes stdin, so the prompt gets EOF and schtasks warns and applies the change.
    const change = await execSchtasks([
      "/Change",
      "/TN",
      params.taskName,
      "/TR",
      params.quotedScript,
    ]);
    changed = change.code === 0;
  }
  if (!changed) {
    return false;
  }
  await runScheduledTaskOrThrow(params.taskName);
  writeFormattedLines(
    params.stdout,
    [
      { label: "Updated Scheduled Task", value: params.taskName },
      { label: "Task script", value: params.scriptPath },
    ],
    { leadingBlankLine: true },
  );
  return true;
}

// `schtasks /Run` exits 0 even when the scheduler ignores the request: on a task that is
// still running it prints a success line and leaves Last Result 0x800710E0 (measured on
// zh-CN Windows 11). Only the task state tells a started task from one that stayed down.
const TASK_START_VERIFY_ATTEMPTS = 3;
const TASK_START_VERIFY_WINDOW_MS = 5_000;
const TASK_START_VERIFY_POLL_MS = 500;

export type ScheduledTaskStartDeps = {
  run: (taskName: string) => Promise<{ code: number; stdout: string; stderr: string }>;
  readRunning: (taskName: string) => Promise<boolean | null>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

export async function startScheduledTaskVerified(
  taskName: string,
  deps: ScheduledTaskStartDeps,
): Promise<{ started: boolean; detail: string }> {
  let lastDetail = "scheduled task did not report Running";
  for (let attempt = 0; attempt < TASK_START_VERIFY_ATTEMPTS; attempt += 1) {
    const run = await deps.run(taskName);
    if (run.code !== 0) {
      lastDetail = `schtasks run failed: ${(run.stderr || run.stdout).trim()}`;
      continue;
    }
    // Ready flips to Running up to ~2.5s after /Run, so a non-running read is not a verdict.
    const deadline = deps.now() + TASK_START_VERIFY_WINDOW_MS;
    while (deps.now() < deadline) {
      if ((await deps.readRunning(taskName)) === true) {
        return { started: true, detail: "" };
      }
      await deps.sleep(TASK_START_VERIFY_POLL_MS);
    }
  }
  return { started: false, detail: lastDetail };
}

// The gateway leaving its port is the end of its work, but its process still exits for a
// moment after that (measured 0.2-2.5s on Windows) and the scheduler reports the instance
// ended only afterwards. This is how long the scheduler gets before /End ends what is left.
const TASK_INSTANCE_END_WAIT_MS = 8_000;
const TASK_INSTANCE_END_POLL_MS = 500;

export type ScheduledTaskEndDeps = Pick<ScheduledTaskStartDeps, "readRunning" | "sleep" | "now">;

/** True once the task reports that its instance ended; false while it keeps reporting otherwise. */
export async function waitScheduledTaskInstanceEnded(
  taskName: string,
  deps: ScheduledTaskEndDeps,
): Promise<boolean> {
  const deadline = deps.now() + TASK_INSTANCE_END_WAIT_MS;
  for (;;) {
    if ((await deps.readRunning(taskName)) === false) {
      return true;
    }
    if (deps.now() >= deadline) {
      return false;
    }
    await deps.sleep(TASK_INSTANCE_END_POLL_MS);
  }
}

async function readScheduledTaskRunning(taskName: string): Promise<boolean | null> {
  const res = await execSchtasks(["/Query", "/TN", taskName, "/V", "/FO", "LIST"]);
  if (res.code !== 0) {
    return null;
  }
  const derived = deriveScheduledTaskRuntimeStatus(parseSchtasksQuery(res.stdout || ""));
  if (derived.status === "running") {
    return true;
  }
  return derived.status === "stopped" ? false : null;
}

// A task created by `schtasks /Create` keeps the scheduler defaults: a 72h execution time
// limit (the gateway is stopped after three days) and stop-on-battery. Refresh the settings
// best-effort; a running instance is not disturbed.
async function refreshScheduledTaskSettingsBestEffort(taskName: string): Promise<void> {
  await updateScheduledTaskSettingsViaPowerShell(taskName);
}

async function runScheduledTaskOrThrow(taskName: string): Promise<void> {
  if (process.platform !== "win32" || isWindowsServiceLegacyMode()) {
    const run = await execSchtasks(["/Run", "/TN", taskName]);
    if (run.code !== 0) {
      throw new Error(`schtasks run failed: ${run.stderr || run.stdout}`.trim());
    }
    return;
  }
  const outcome = await startScheduledTaskVerified(taskName, {
    run: async (name) => await execSchtasks(["/Run", "/TN", name]),
    readRunning: readScheduledTaskRunning,
    sleep: async (ms) => {
      await sleep(ms);
    },
    now: Date.now,
  });
  if (!outcome.started) {
    throw new Error(outcome.detail);
  }
}

function describeRegistrationFailure(parts: Array<{ source: string; detail: string }>): string {
  return parts
    .filter((part) => part.detail.trim())
    .map((part) => `${part.source}: ${part.detail.trim()}`)
    .join("; ")
    .slice(0, 400);
}

async function installStartupFallback(params: {
  env: GatewayServiceEnv;
  stdout: NodeJS.WritableStream;
  description: string;
  scriptPath: string;
  reason?: string;
}): Promise<void> {
  if (params.reason) {
    params.stdout.write(`${formatLine("Scheduled Task registration failed", params.reason)}\n`);
  }
  const startupEntryPath = resolveStartupEntryPath(params.env);
  await fs.mkdir(path.dirname(startupEntryPath), { recursive: true });
  const launcher = buildStartupLauncherScript({
    description: params.description,
    scriptPath: params.scriptPath,
  });
  await fs.writeFile(startupEntryPath, launcher, "utf8");
  launchFallbackTaskScript(params.scriptPath);
  writeFormattedLines(
    params.stdout,
    [
      { label: "Installed Windows login item", value: startupEntryPath },
      { label: "Task script", value: params.scriptPath },
    ],
    { leadingBlankLine: true },
  );
}

async function activateScheduledTask(params: {
  env: GatewayServiceEnv;
  stdout: NodeJS.WritableStream;
  scriptPath: string;
  description?: string;
}) {
  const taskDescription = params.description ?? "KaijiBot Gateway";

  const taskName = resolveTaskName(params.env);
  const quotedScript = quoteSchtasksArg(params.scriptPath);

  if (await updateExistingScheduledTask({ ...params, taskName, quotedScript })) {
    return;
  }

  const baseArgs = [
    "/Create",
    "/F",
    "/SC",
    "ONLOGON",
    "/RL",
    "LIMITED",
    "/TN",
    taskName,
    "/TR",
    quotedScript,
  ];
  const taskUser = resolveTaskUser(params.env);
  const legacyMode = isWindowsServiceLegacyMode();
  const failureParts: Array<{ source: string; detail: string }> = [];

  // Primary path: registers a per-user logon trigger without elevation and without the
  // scheduler defaults that stop a long-running gateway.
  if (!legacyMode) {
    const registered = await registerScheduledTaskViaPowerShell({
      taskName,
      scriptPath: params.scriptPath,
      taskUser,
    });
    if (registered.ok) {
      await runScheduledTaskOrThrow(taskName);
      writeInstalledScheduledTask(params.stdout, taskName, params.scriptPath);
      return;
    }
    failureParts.push({ source: "PowerShell", detail: registered.detail });
  }

  // `/RU <user> /NP /IT` is rejected outright (0x80004005: /IT cannot combine with /NP), so
  // outside legacy mode only the plain interactive form is tried.
  let create = legacyMode
    ? await execSchtasks(taskUser ? [...baseArgs, "/RU", taskUser, "/NP", "/IT"] : baseArgs)
    : await execSchtasks(baseArgs);
  if (create.code !== 0 && taskUser && legacyMode) {
    create = await execSchtasks(baseArgs);
  }
  if (create.code === 0) {
    if (!legacyMode) {
      await refreshScheduledTaskSettingsBestEffort(taskName);
    }
    await runScheduledTaskOrThrow(taskName);
    writeInstalledScheduledTask(params.stdout, taskName, params.scriptPath);
    return;
  }

  const detail = create.stderr || create.stdout;
  if (legacyMode) {
    if (shouldFallbackToStartupEntry({ code: create.code, detail })) {
      await installStartupFallback({
        env: params.env,
        stdout: params.stdout,
        description: taskDescription,
        scriptPath: params.scriptPath,
      });
      return;
    }
    throw new Error(`schtasks create failed: ${detail}`.trim());
  }

  // The wording of the failure is locale-dependent; what matters is that no task exists.
  failureParts.push({ source: "schtasks", detail });
  await installStartupFallback({
    env: params.env,
    stdout: params.stdout,
    description: taskDescription,
    scriptPath: params.scriptPath,
    reason: describeRegistrationFailure(failureParts),
  });
}

function writeInstalledScheduledTask(
  stdout: NodeJS.WritableStream,
  taskName: string,
  scriptPath: string,
): void {
  // Ensure we don't end up writing to a clack spinner line (wizards show progress without a newline).
  writeFormattedLines(
    stdout,
    [
      { label: "Installed Scheduled Task", value: taskName },
      { label: "Task script", value: scriptPath },
    ],
    { leadingBlankLine: true },
  );
}

function resolveWatchdogTaskName(env: GatewayServiceEnv): string {
  const override = env.KAIJIBOT_WATCHDOG_TASK_NAME?.trim();
  if (override) {
    return override;
  }
  return resolveGatewayWatchdogTaskName(env.KAIJIBOT_PROFILE);
}

export function resolveWatchdogScriptsDir(env: GatewayServiceEnv): string {
  return path.join(resolveGatewayStateDir(env), "scripts");
}

export function resolveWatchdogLogDir(env: GatewayServiceEnv): string {
  return path.join(resolveGatewayStateDir(env), "logs");
}

export function buildWatchdogCmdScript(env: GatewayServiceEnv): string {
  const logDir = resolveWatchdogLogDir(env);
  const gatewayTaskName = resolveTaskName(env);
  assertNoCmdLineBreak(gatewayTaskName, "Gateway task name for watchdog");

  const lines: string[] = [
    "@echo off",
    "rem KaijiBot Gateway Watchdog - checks if gateway is running",
    "setlocal",
    "",
    `set "LOGDIR=${logDir}"`,
    'if not exist "%LOGDIR%" mkdir "%LOGDIR%"',
    'set "LOGFILE=%LOGDIR%\\watchdog.log"',
    "",
    "powershell -NoProfile -Command \"if (Get-CimInstance Win32_Process -Filter \\\"Name='node.exe'\\\" | Where-Object { $_.CommandLine -match 'kaijibot.*gateway' }) { exit 0 } else { exit 1 }\"",
    "if errorlevel 1 (",
    '    echo [%date% %time%] Gateway not running, triggering restart ^>^> "%LOGFILE%"',
    `    schtasks /run /tn "${gatewayTaskName}"`,
    ") else (",
    '    echo [%date% %time%] Gateway is running ^>^> "%LOGFILE%"',
    ")",
    "endlocal",
  ];
  return `${lines.join("\r\n")}\r\n`;
}

export function buildWatchdogVbsScript(env: GatewayServiceEnv): string {
  const scriptsDir = resolveWatchdogScriptsDir(env);
  const cmdPath = path.join(scriptsDir, "watchdog.cmd");
  const escapedPath = cmdPath.replace(/"/g, '""');
  const lines: string[] = [
    "' KaijiBot Gateway Watchdog VBS wrapper - runs watchdog.cmd without visible window",
    'Set objShell = CreateObject("WScript.Shell")',
    `objShell.Run "cmd /c ""${escapedPath}""", 0, True`,
  ];
  return `${lines.join("\r\n")}\r\n`;
}

export async function installWatchdogTask(
  env: GatewayServiceEnv,
  stdout: NodeJS.WritableStream,
): Promise<void> {
  const scriptsDir = resolveWatchdogScriptsDir(env);
  await fs.mkdir(scriptsDir, { recursive: true });

  const cmdPath = path.join(scriptsDir, "watchdog.cmd");
  const cmdContent = buildWatchdogCmdScript(env);
  await fs.writeFile(cmdPath, cmdContent, "utf8");

  const vbsPath = path.join(scriptsDir, "watchdog.vbs");
  const vbsContent = buildWatchdogVbsScript(env);
  await fs.writeFile(vbsPath, vbsContent, "utf8");

  const taskName = resolveWatchdogTaskName(env);
  const trValue = `wscript.exe ${quoteSchtasksArg(vbsPath)}`;
  const baseArgs = [
    "/Create",
    "/F",
    "/SC",
    "MINUTE",
    "/MO",
    "1",
    "/RL",
    "LIMITED",
    "/TN",
    taskName,
    "/TR",
    trValue,
  ];

  const taskUser = resolveTaskUser(env);
  let create = await execSchtasks(
    taskUser ? [...baseArgs, "/RU", taskUser, "/NP", "/IT"] : baseArgs,
  );
  if (create.code !== 0 && taskUser) {
    create = await execSchtasks(baseArgs);
  }
  if (create.code !== 0) {
    const detail = create.stderr || create.stdout;
    if (shouldFallbackToStartupEntry({ code: create.code, detail })) {
      return;
    }
    stdout.write(`${formatLine("Watchdog task creation skipped", detail.trim())}\n`);
    return;
  }

  if (!isWindowsServiceLegacyMode()) {
    // The watchdog is created through schtasks and so keeps the scheduler defaults measured
    // on Windows 11: "do not start on batteries". An unplugged laptop would lose its
    // supervision; the gateway task's settings refresh covers that.
    await refreshScheduledTaskSettingsBestEffort(taskName);
  }

  writeFormattedLines(
    stdout,
    [
      { label: "Installed Scheduled Task", value: taskName },
      { label: "Watchdog script", value: cmdPath },
      { label: "Watchdog VBS wrapper", value: vbsPath },
    ],
    { leadingBlankLine: true },
  );
}

export async function uninstallWatchdogTask(
  env: GatewayServiceEnv,
  stdout: NodeJS.WritableStream,
): Promise<void> {
  const taskName = resolveWatchdogTaskName(env);

  try {
    const res = await execSchtasks(["/Query", "/TN", taskName]);
    if (res.code === 0) {
      await execSchtasks(["/Delete", "/F", "/TN", taskName]);
      stdout.write(`${formatLine("Removed Scheduled Task", taskName)}\n`);
    }
  } catch {
    // Task might not exist, skip silently
  }

  const scriptsDir = resolveWatchdogScriptsDir(env);
  for (const filename of ["watchdog.cmd", "watchdog.vbs"] as const) {
    const filePath = path.join(scriptsDir, filename);
    try {
      await fs.unlink(filePath);
      stdout.write(`${formatLine("Removed watchdog script", filePath)}\n`);
    } catch {
      // File might not exist, skip silently
    }
  }
}

async function readScriptIfPresent(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function watchdogScriptsAreCurrent(env: GatewayServiceEnv): Promise<boolean> {
  const scriptsDir = resolveWatchdogScriptsDir(env);
  const [cmd, vbs] = await Promise.all([
    readScriptIfPresent(path.join(scriptsDir, "watchdog.cmd")),
    readScriptIfPresent(path.join(scriptsDir, "watchdog.vbs")),
  ]);
  return cmd === buildWatchdogCmdScript(env) && vbs === buildWatchdogVbsScript(env);
}

async function scheduledTasksAreRegistered(env: GatewayServiceEnv): Promise<boolean> {
  if (!(await isRegisteredScheduledTask(env))) {
    return false;
  }
  try {
    return (await execSchtasks(["/Query", "/TN", resolveWatchdogTaskName(env)])).code === 0;
  } catch {
    return false;
  }
}

export async function installScheduledTask(
  args: GatewayServiceInstallArgs,
): Promise<{ scriptPath: string }> {
  const staged = await writeScheduledTaskScript(args);
  if (
    args.skipUnchanged &&
    staged.unchanged &&
    (await watchdogScriptsAreCurrent(args.env)) &&
    (await scheduledTasksAreRegistered(args.env))
  ) {
    writeFormattedLines(
      args.stdout,
      [{ label: "Scheduled Task up to date", value: resolveTaskName(args.env) }],
      { leadingBlankLine: true },
    );
    return { scriptPath: staged.scriptPath };
  }
  await activateScheduledTask({
    env: args.env,
    stdout: args.stdout,
    scriptPath: staged.scriptPath,
    description: staged.taskDescription,
  });
  try {
    await installWatchdogTask(args.env, args.stdout);
  } catch {
    // Watchdog is best-effort; skip silently if schtasks unavailable
  }
  return { scriptPath: staged.scriptPath };
}

export async function uninstallScheduledTask({
  env,
  stdout,
}: GatewayServiceManageArgs): Promise<void> {
  await assertSchtasksAvailable();
  const taskName = resolveTaskName(env);
  const taskInstalled = await isRegisteredScheduledTask(env).catch(() => false);
  if (taskInstalled) {
    await execSchtasks(["/Delete", "/F", "/TN", taskName]);
  }

  try {
    await uninstallWatchdogTask(env, stdout);
  } catch {
    // Watchdog cleanup is best-effort
  }

  const startupEntryPath = resolveStartupEntryPath(env);
  try {
    await fs.unlink(startupEntryPath);
    stdout.write(`${formatLine("Removed Windows login item", startupEntryPath)}\n`);
  } catch {}

  const scriptPath = resolveTaskScriptPath(env);
  try {
    await fs.unlink(scriptPath);
    stdout.write(`${formatLine("Removed task script", scriptPath)}\n`);
  } catch {
    stdout.write(`Task script not found at ${scriptPath}\n`);
  }
}

function isTaskNotRunning(res: { stdout: string; stderr: string; code: number }): boolean {
  const detail = normalizeLowercaseStringOrEmpty(res.stderr || res.stdout);
  return detail.includes("not running");
}

// `schtasks /End` kills the task's whole process tree, cutting off whatever the gateway was
// doing. The gateway is asked to drain and exit by itself first; /End stays as the stop for
// everything that request cannot reach. True only once the gateway is gone and the task
// reports that its instance has ended.
const taskEndDeps: ScheduledTaskEndDeps = {
  readRunning: async (taskName) => readScheduledTaskRunning(taskName).catch(() => null),
  sleep: async (ms) => {
    await sleep(ms);
  },
  now: Date.now,
};

export async function endGatewayByRequest(
  params: { env: GatewayServiceEnv; port: number | null; taskName: string },
  deps: ScheduledTaskEndDeps = taskEndDeps,
): Promise<boolean> {
  if (process.platform !== "win32" || isWindowsServiceLegacyMode() || !params.port) {
    return false;
  }
  const { stopGatewayGracefully } = await import("../infra/gateway-graceful-stop-client.js");
  const auth = await readScheduledTaskGatewayAuth(params.env);
  const outcome = await stopGatewayGracefully({
    port: params.port,
    reason: "gateway stop",
    ...(auth ? { auth } : {}),
  });
  if (outcome.kind !== "stopped") {
    return false;
  }
  // The gateway exiting ends the task instance, but the scheduler can lag behind it.
  return await waitScheduledTaskInstanceEnded(params.taskName, deps);
}

export async function stopScheduledTask({ stdout, env }: GatewayServiceControlArgs): Promise<void> {
  const effectiveEnv = env ?? (process.env as GatewayServiceEnv);
  try {
    await assertSchtasksAvailable();
  } catch (err) {
    if (await isStartupEntryInstalled(effectiveEnv)) {
      await stopStartupEntry(effectiveEnv, stdout);
      return;
    }
    throw err;
  }
  if (!(await isRegisteredScheduledTask(effectiveEnv))) {
    if (await isStartupEntryInstalled(effectiveEnv)) {
      await stopStartupEntry(effectiveEnv, stdout);
      return;
    }
  }
  const taskName = resolveTaskName(effectiveEnv);
  const stopPort = await resolveScheduledTaskPort(effectiveEnv);
  if (!(await endGatewayByRequest({ env: effectiveEnv, port: stopPort, taskName }))) {
    const res = await execSchtasks(["/End", "/TN", taskName]);
    if (res.code !== 0 && !isTaskNotRunning(res)) {
      // The "not running" wording is localized; the task state is not.
      const runningNow =
        process.platform === "win32" && !isWindowsServiceLegacyMode()
          ? await readScheduledTaskRunning(taskName).catch(() => null)
          : null;
      if (runningNow !== false) {
        throw new Error(`schtasks end failed: ${res.stderr || res.stdout}`.trim());
      }
    }
  }
  await terminateScheduledTaskGatewayListeners(effectiveEnv);
  await terminateInstalledStartupRuntime(effectiveEnv);
  if (stopPort) {
    const released = await waitForGatewayPortRelease(stopPort);
    if (!released) {
      await terminateBusyPortListeners(stopPort);
      const releasedAfterForce = await waitForGatewayPortRelease(stopPort, 2_000);
      if (!releasedAfterForce) {
        throw new Error(`gateway port ${stopPort} is still busy after stop`);
      }
    }
  }
  stdout.write(`${formatLine("Stopped Scheduled Task", taskName)}\n`);
}

export async function restartScheduledTask({
  stdout,
  env,
}: GatewayServiceControlArgs): Promise<GatewayServiceRestartResult> {
  const effectiveEnv = env ?? (process.env as GatewayServiceEnv);
  try {
    await assertSchtasksAvailable();
  } catch (err) {
    if (await isStartupEntryInstalled(effectiveEnv)) {
      return await restartStartupEntry(effectiveEnv, stdout);
    }
    throw err;
  }
  if (!(await isRegisteredScheduledTask(effectiveEnv))) {
    if (await isStartupEntryInstalled(effectiveEnv)) {
      return await restartStartupEntry(effectiveEnv, stdout);
    }
  }
  const taskName = resolveTaskName(effectiveEnv);
  const restartPort = await resolveScheduledTaskPort(effectiveEnv);
  if (!(await endGatewayByRequest({ env: effectiveEnv, port: restartPort, taskName }))) {
    await execSchtasks(["/End", "/TN", taskName]);
  }
  await terminateScheduledTaskGatewayListeners(effectiveEnv);
  await terminateInstalledStartupRuntime(effectiveEnv);
  if (restartPort) {
    const released = await waitForGatewayPortRelease(restartPort);
    if (!released) {
      await terminateBusyPortListeners(restartPort);
      const releasedAfterForce = await waitForGatewayPortRelease(restartPort, 2_000);
      if (!releasedAfterForce) {
        throw new Error(`gateway port ${restartPort} is still busy before restart`);
      }
    }
  }
  await runScheduledTaskOrThrow(taskName);
  stdout.write(`${formatLine("Restarted Scheduled Task", taskName)}\n`);
  return { outcome: "completed" };
}

export async function isScheduledTaskInstalled(args: GatewayServiceEnvArgs): Promise<boolean> {
  const effectiveEnv = args.env ?? (process.env as GatewayServiceEnv);
  if (await isRegisteredScheduledTask(effectiveEnv)) {
    return true;
  }
  return await isStartupEntryInstalled(effectiveEnv);
}

export async function readScheduledTaskRuntime(
  env: GatewayServiceEnv = process.env as GatewayServiceEnv,
): Promise<GatewayServiceRuntime> {
  try {
    await assertSchtasksAvailable();
  } catch (err) {
    if (await isStartupEntryInstalled(env)) {
      return await resolveFallbackRuntime(env);
    }
    return {
      status: "unknown",
      detail: String(err),
    };
  }
  const taskName = resolveTaskName(env);
  const res = await execSchtasks(["/Query", "/TN", taskName, "/V", "/FO", "LIST"]);
  if (res.code !== 0) {
    if (await isStartupEntryInstalled(env)) {
      return await resolveFallbackRuntime(env);
    }
    const detail = (res.stderr || res.stdout).trim();
    const listedTaskNames =
      process.platform === "win32" && !isWindowsServiceLegacyMode()
        ? await listScheduledTaskNames()
        : undefined;
    const missing = classifyMissingScheduledTaskQuery({ detail, taskName, listedTaskNames });
    return {
      status: missing ? "stopped" : "unknown",
      detail: detail || undefined,
      missingUnit: missing,
    };
  }
  const parsed = parseSchtasksQuery(res.stdout || "");
  const derived = deriveScheduledTaskRuntimeStatus(parsed);
  return {
    status: derived.status,
    state: parsed.status,
    lastRunTime: parsed.lastRunTime,
    lastRunResult: parsed.lastRunResult,
    ...(derived.detail ? { detail: derived.detail } : {}),
  };
}

// zh-CN prints the same failure as "错误: 系统找不到指定的文件。"; other locales use other
// words, so the task listing decides when the text does not.
const TASK_MISSING_RE = /cannot find the file|not found|找不到/i;
const TASK_ACCESS_DENIED_RE = /access is denied|拒绝访问/i;

export function classifyMissingScheduledTaskQuery(params: {
  detail: string;
  taskName: string;
  listedTaskNames?: readonly string[] | null;
}): boolean {
  if (TASK_MISSING_RE.test(params.detail)) {
    return true;
  }
  const listedTaskNames = params.listedTaskNames;
  if (listedTaskNames == null || TASK_ACCESS_DENIED_RE.test(params.detail)) {
    return false;
  }
  return !listedTaskNames.includes(params.taskName);
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char !== '"') {
        field += char;
      } else if (line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        quoted = false;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      fields.push(field);
      field = "";
    } else {
      field += char;
    }
  }
  fields.push(field);
  return fields;
}

// `schtasks /Query /FO CSV /NH` rows start with the host name; the task path follows.
// Output is code-page decoded by the command runner before it gets here.
export function parseSchtasksCsvTaskNames(csv: string): string[] {
  const names: string[] = [];
  for (const rawLine of csv.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const name = parseCsvLine(line)[1]?.trim();
    if (name) {
      names.push(name.replace(/^\\/, ""));
    }
  }
  return names;
}

async function listScheduledTaskNames(): Promise<string[] | null> {
  const res = await execSchtasks(["/Query", "/FO", "CSV", "/NH"]);
  if (res.code !== 0) {
    return null;
  }
  return parseSchtasksCsvTaskNames(res.stdout);
}

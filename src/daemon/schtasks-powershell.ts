import { spawn } from "node:child_process";

// Windows PowerShell (5.1, built into Windows 10/11) `ScheduledTasks` cmdlets. They do what
// `schtasks.exe` cannot: register a per-user logon trigger without elevation, set an
// unlimited execution time limit (schtasks defaults to 72h, after which it stops the task)
// and keep battery power from stopping the gateway.

const POWERSHELL_TIMEOUT_MS = 30_000;
const OK_MARKER = "KAIJIBOT_TASK_OK";
const ERROR_MARKER = "KAIJIBOT_TASK_ERR";

export type WindowsTaskPowerShellResult =
  | { ok: true }
  | {
      ok: false;
      reason: "unsupported-platform" | "not-available" | "failed";
      detail: string;
    };

export type PowerShellRunResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
};

export type PowerShellRunner = (script: string) => Promise<PowerShellRunResult | null>;

export function quotePowerShellSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function encodePowerShellScript(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

function buildTaskOperationScript(bodyLines: string[]): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    // Chinese exception messages must not depend on the console code page.
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "try {",
    ...bodyLines.map((line) => `  ${line}`),
    `  Write-Output '${OK_MARKER}'`,
    "} catch {",
    `  Write-Output ('${ERROR_MARKER} ' + $_.Exception.Message)`,
    "  exit 1",
    "}",
  ].join("\r\n");
}

function buildGatewayTaskSettingsLine(): string {
  return (
    "New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) " +
    "-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew"
  );
}

export function buildRegisterScheduledTaskScript(params: {
  taskName: string;
  scriptPath: string;
  taskUser?: string | null;
}): string {
  const taskName = quotePowerShellSingleQuoted(params.taskName);
  const triggerUser = params.taskUser
    ? ` -User ${quotePowerShellSingleQuoted(params.taskUser)}`
    : "";
  return buildTaskOperationScript([
    `$action = New-ScheduledTaskAction -Execute ${quotePowerShellSingleQuoted(params.scriptPath)}`,
    `$trigger = New-ScheduledTaskTrigger -AtLogOn${triggerUser}`,
    `$settings = ${buildGatewayTaskSettingsLine()}`,
    `Register-ScheduledTask -TaskName ${taskName} -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null`,
  ]);
}

// Settings only: the principal stays as installed, and a running instance keeps running
// (measured on Windows 11: re-registering a task leaves the live instance alone).
export function buildUpdateScheduledTaskSettingsScript(taskName: string): string {
  return buildTaskOperationScript([
    `$settings = ${buildGatewayTaskSettingsLine()}`,
    `Set-ScheduledTask -TaskName ${quotePowerShellSingleQuoted(taskName)} -Settings $settings | Out-Null`,
  ]);
}

// Replaces `schtasks /Change /TR`, which prompts for the account password on an
// interactive task and blocks an unattended run that inherited a terminal.
export function buildUpdateScheduledTaskActionScript(params: {
  taskName: string;
  scriptPath: string;
}): string {
  return buildTaskOperationScript([
    `$action = New-ScheduledTaskAction -Execute ${quotePowerShellSingleQuoted(params.scriptPath)}`,
    `Set-ScheduledTask -TaskName ${quotePowerShellSingleQuoted(params.taskName)} -Action $action | Out-Null`,
  ]);
}

export async function runWindowsPowerShellScript(
  script: string,
  timeoutMs: number = POWERSHELL_TIMEOUT_MS,
): Promise<PowerShellRunResult | null> {
  if (process.platform !== "win32") {
    return null;
  }
  return await new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encodePowerShellScript(script),
      ],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout: "", stderr: "", timedOut: false, spawnError: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
      });
    });
  });
}

function classifyPowerShellRun(
  operation: string,
  run: PowerShellRunResult | null,
): WindowsTaskPowerShellResult {
  if (run == null) {
    return {
      ok: false,
      reason: "unsupported-platform",
      detail: `${operation}: PowerShell ScheduledTasks cmdlets need Windows`,
    };
  }
  if (run.code === 0 && !run.timedOut && !run.spawnError && run.stdout.includes(OK_MARKER)) {
    return { ok: true };
  }
  const output = `${run.stdout}\n${run.stderr}`;
  const markerLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith(ERROR_MARKER));
  let detail: string;
  let reason: "failed" | "not-available" = "failed";
  if (markerLine) {
    detail = markerLine.slice(ERROR_MARKER.length).trim();
  } else if (run.timedOut) {
    detail = `${operation}: PowerShell timed out`;
  } else if (run.spawnError) {
    detail = `${operation}: ${run.spawnError}`;
    reason = "not-available";
  } else {
    detail = `${operation}: ${output.trim() || `PowerShell exit code ${String(run.code)}`}`;
  }
  return { ok: false, reason, detail };
}

export async function registerScheduledTaskViaPowerShell(
  params: { taskName: string; scriptPath: string; taskUser?: string | null },
  run: PowerShellRunner = runWindowsPowerShellScript,
): Promise<WindowsTaskPowerShellResult> {
  return classifyPowerShellRun(
    "register scheduled task",
    await run(buildRegisterScheduledTaskScript(params)),
  );
}

export async function updateScheduledTaskSettingsViaPowerShell(
  taskName: string,
  run: PowerShellRunner = runWindowsPowerShellScript,
): Promise<WindowsTaskPowerShellResult> {
  return classifyPowerShellRun(
    "update scheduled task settings",
    await run(buildUpdateScheduledTaskSettingsScript(taskName)),
  );
}

export async function updateScheduledTaskActionViaPowerShell(
  params: { taskName: string; scriptPath: string },
  run: PowerShellRunner = runWindowsPowerShellScript,
): Promise<WindowsTaskPowerShellResult> {
  return classifyPowerShellRun(
    "update scheduled task action",
    await run(buildUpdateScheduledTaskActionScript(params)),
  );
}

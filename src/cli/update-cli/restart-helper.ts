import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_GATEWAY_PORT } from "../../config/paths.js";
import { quoteCmdScriptArg } from "../../daemon/cmd-argv.js";
import {
  resolveGatewayLaunchAgentLabel,
  resolveGatewaySystemdServiceName,
  resolveGatewayWindowsTaskName,
} from "../../daemon/constants.js";
import {
  renderPosixRestartLogSetup,
  resolveGatewayRestartLogPath,
  shellEscapeRestartLogValue,
} from "../../daemon/restart-logs.js";
import { resolveTaskScriptPath } from "../../daemon/task-script-path.js";
import { gatewayPortCommandLineRegexSource } from "../../infra/gateway-port-pattern.js";
import {
  resolveWatchdogRestartMarkerPath,
  resolveWatchdogStoppedMarkerPath,
} from "../../infra/watchdog-guard.js";
import { normalizeOptionalString } from "../../shared/string-coerce.js";

/**
 * Shell-escape a string for embedding in single-quoted shell arguments.
 * Replaces every `'` with `'\''` (end quote, escaped quote, resume quote).
 * For batch scripts, validates against special characters instead.
 */
function shellEscape(value: string): string {
  return value.replace(/'/g, "'\\''");
}

/** Validates a task name is safe for embedding in Windows restart scripts. */
function isWindowsTaskNameSafe(value: string): boolean {
  return /^[A-Za-z0-9 _\-().]+$/.test(value);
}

function powerShellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function resolveSystemdUnit(env: NodeJS.ProcessEnv): string {
  const override = normalizeOptionalString(env.KAIJIBOT_SYSTEMD_UNIT);
  if (override) {
    return override.endsWith(".service") ? override : `${override}.service`;
  }
  return `${resolveGatewaySystemdServiceName(env.KAIJIBOT_PROFILE)}.service`;
}

function resolveLaunchdLabel(env: NodeJS.ProcessEnv): string {
  const override = normalizeOptionalString(env.KAIJIBOT_LAUNCHD_LABEL);
  if (override) {
    return override;
  }
  return resolveGatewayLaunchAgentLabel(env.KAIJIBOT_PROFILE);
}

function resolveWindowsTaskName(env: NodeJS.ProcessEnv): string {
  const override = env.KAIJIBOT_WINDOWS_TASK_NAME?.trim();
  if (override) {
    return override;
  }
  return resolveGatewayWindowsTaskName(env.KAIJIBOT_PROFILE);
}

/**
 * Prepares a standalone script to restart the gateway service.
 * This script is written to a temporary directory and does not depend on
 * the installed package files, ensuring restart capability even if the
 * update process temporarily removes or corrupts installation files.
 */
export async function prepareRestartScript(
  env: NodeJS.ProcessEnv = process.env,
  gatewayPort: number = DEFAULT_GATEWAY_PORT,
): Promise<string | null> {
  const timestamp = Date.now();
  const platform = process.platform;

  let scriptContent = "";
  let filename = "";

  try {
    if (platform === "linux") {
      const unitName = resolveSystemdUnit(env);
      const escaped = shellEscape(unitName);
      const logSetup = renderPosixRestartLogSetup({ ...process.env, ...env });
      filename = `kaijibot-restart-${timestamp}.sh`;
      scriptContent = `#!/bin/sh
# Standalone restart script — survives parent process termination.
# Wait briefly to ensure file locks are released after update.
sleep 1
exec 3>&2
${logSetup}
printf '[%s] kaijibot restart attempt source=update target=%s\\n' "$(date -u +%FT%TZ)" '${escaped}' >&2
if systemctl --user is-active --quiet '${escaped}' || systemctl --user is-enabled --quiet '${escaped}'; then
  if systemctl --user restart '${escaped}'; then
    status=0
    printf '[%s] kaijibot restart done source=update\\n' "$(date -u +%FT%TZ)" >&2
  else
    status=$?
    printf '[%s] kaijibot restart failed source=update status=%s\\n' "$(date -u +%FT%TZ)" "$status" >&2
  fi
elif systemctl is-active --quiet '${escaped}' || systemctl is-enabled --quiet '${escaped}'; then
  status=78
  printf '[%s] system-scoped kaijibot gateway unit detected; update cannot restart it without sudo. Run: sudo systemctl restart %s\\n' "$(date -u +%FT%TZ)" '${escaped}' >&2
  printf '[%s] system-scoped kaijibot gateway unit detected; update cannot restart it without sudo. Run: sudo systemctl restart %s\\n' "$(date -u +%FT%TZ)" '${escaped}' >&3 2>/dev/null || true
else
  if systemctl --user restart '${escaped}'; then
    status=0
    printf '[%s] kaijibot restart done source=update\\n' "$(date -u +%FT%TZ)" >&2
  else
    status=$?
    printf '[%s] kaijibot restart failed source=update status=%s\\n' "$(date -u +%FT%TZ)" "$status" >&2
  fi
fi
# Self-cleanup
script_dir=$(dirname "$0")
exec 3>&-
rm -f "$0"
rmdir "$script_dir" 2>/dev/null || true
exit "$status"
`;
    } else if (platform === "darwin") {
      const label = resolveLaunchdLabel(env);
      const escaped = shellEscape(label);
      // Fallback to 501 if getuid is not available (though it should be on macOS)
      const uid = process.getuid ? process.getuid() : 501;
      // Resolve HOME at generation time via env/process.env to match launchd.ts,
      // and shell-escape the label in the plist filename to prevent injection.
      const home = normalizeOptionalString(env.HOME) || process.env.HOME || os.homedir();
      const plistPath = path.join(home, "Library", "LaunchAgents", `${label}.plist`);
      const escapedPlistPath = shellEscape(plistPath);
      const logSetup = renderPosixRestartLogSetup({ ...process.env, ...env });
      filename = `kaijibot-restart-${timestamp}.sh`;
      scriptContent = `#!/bin/sh
# Standalone restart script — survives parent process termination.
# Wait briefly to ensure file locks are released after update.
sleep 1
# Capture launchctl output so bootstrap/kickstart failures leave a durable
# audit trail. Log setup is best-effort: restart must still run if the log path
# is temporarily unavailable.
${logSetup}
printf '[%s] kaijibot restart attempt source=update target=%s\\n' "$(date -u +%FT%TZ)" '${shellEscapeRestartLogValue(label)}' >&2
# Try kickstart first (works when the service is still registered).
# If it fails (e.g. after bootout), clear any persisted disabled state,
# then re-register via bootstrap. Bootstrap loads RunAtLoad agents, so the
# fallback must not immediately kickstart -k the freshly spawned gateway.
# The final status is captured
# before self-cleanup so a genuine failure remains observable.
status=0
if ! launchctl kickstart -k 'gui/${uid}/${escaped}'; then
  launchctl enable 'gui/${uid}/${escaped}'
  if launchctl bootstrap 'gui/${uid}' '${escapedPlistPath}'; then
    status=0
  else
    launchctl kickstart -k 'gui/${uid}/${escaped}'
    status=$?
  fi
fi
if [ "$status" -eq 0 ]; then
  printf '[%s] kaijibot restart done source=update\\n' "$(date -u +%FT%TZ)" >&2
else
  printf '[%s] kaijibot restart failed source=update status=%s\\n' "$(date -u +%FT%TZ)" "$status" >&2
fi
# Self-cleanup (log is retained under the KaijiBot state logs directory).
script_dir=$(dirname "$0")
rm -f "$0"
rmdir "$script_dir" 2>/dev/null || true
exit "$status"
`;
    } else if (platform === "win32") {
      const taskName = resolveWindowsTaskName(env);
      if (!isWindowsTaskNameSafe(taskName)) {
        return null;
      }
      const port =
        Number.isFinite(gatewayPort) && gatewayPort > 0 ? gatewayPort : DEFAULT_GATEWAY_PORT;
      const restartLogPath = resolveGatewayRestartLogPath({ ...process.env, ...env });
      const quotedLogPath = powerShellSingleQuote(restartLogPath);
      const quotedTaskName = powerShellSingleQuote(taskName);
      // The task script is what the Scheduled Task runs; it doubles as the Startup-folder launcher.
      const quotedTaskScriptPath = powerShellSingleQuote(
        resolveTaskScriptPath({ ...process.env, ...env }),
      );
      // The update holds the watchdog until this script has started the gateway again, and a
      // stop that came before the update is over once it does.
      const quotedHoldMarkerPath = powerShellSingleQuote(
        resolveWatchdogRestartMarkerPath({ ...process.env, ...env }),
      );
      const quotedStoppedMarkerPath = powerShellSingleQuote(
        resolveWatchdogStoppedMarkerPath({ ...process.env, ...env }),
      );
      filename = `kaijibot-restart-${timestamp}.cmd`;
      scriptContent = `@echo off
REM Standalone restart script - survives parent process termination.
REM Keep this as a cmd wrapper so Group Policy script execution policies
REM cannot block the update restart handoff before schtasks.exe runs.
setlocal
set "KAIJIBOT_RESTART_SCRIPT=%~f0"
set "KAIJIBOT_RESTART_SCRIPT_DIR=%~dp0."
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=$env:KAIJIBOT_RESTART_SCRIPT; $s=Get-Content -Raw -Encoding UTF8 -LiteralPath $p; $m='# POWERSHELL'; $i=$s.IndexOf($m); if ($i -lt 0) { exit 1 }; Invoke-Expression $s.Substring($i)"
exit /b %ERRORLEVEL%
# POWERSHELL
# Wait briefly to ensure file locks are released after update.
$ErrorActionPreference = "Continue"
Start-Sleep -Seconds 2

$logPath = ${quotedLogPath}
try {
  $logDir = Split-Path -Parent $logPath
  New-Item -ItemType Directory -Path $logDir -Force | Out-Null
  Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] kaijibot restart log initialized"
} catch {
  # Restart should still run if log setup is unavailable.
}

function Write-RestartLog {
  param([string]$Message)
  try {
    Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] $Message"
  } catch {
  }
}

function Join-KaijiBotProcessArguments {
  param([string[]]$Arguments)
  ($Arguments | ForEach-Object {
    if ($_ -match "\\s") {
      '"' + $_ + '"'
    } else {
      $_
    }
  }) -join " "
}

function Invoke-KaijiBotSchtasksWithTimeout {
  param(
    [string[]]$Arguments,
    [int]$TimeoutSeconds
  )
  $process = $null
  try {
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = "schtasks.exe"
    $startInfo.Arguments = Join-KaijiBotProcessArguments -Arguments $Arguments
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $process = [System.Diagnostics.Process]::Start($startInfo)
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
      try {
        $process.Kill()
      } catch {
      }
      Write-RestartLog "kaijibot restart schtasks timeout source=update args=$($Arguments -join ' ')"
      return 124
    }
    $stdout = $process.StandardOutput.ReadToEnd()
    $stderr = $process.StandardError.ReadToEnd()
    if ($stdout) {
      Write-RestartLog $stdout.Trim()
    }
    if ($stderr) {
      Write-RestartLog $stderr.Trim()
    }
    return $process.ExitCode
  } catch {
    Write-RestartLog "kaijibot restart schtasks failed source=update args=$($Arguments -join ' ') error=$($_.Exception.Message)"
    return 1
  }
}

function Get-KaijiBotScheduledTaskState {
  param([string]$TaskName)
  try {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
    if ($task -and $task.State) {
      return [string]$task.State
    }
  } catch {
  }

  try {
    # Locale-independent fallback: in the verbose listing the last result is the only bare
    # number (schtasks prints it in the console code page, so its labels are unreadable).
    $queryOutput = & schtasks.exe /Query /TN $TaskName /V /FO LIST 2>$null
    foreach ($line in $queryOutput) {
      if ($line -match ":\\s*(0x[0-9a-fA-F]+|-?\\d+)\\s*$") {
        $resultCode = $Matches[1]
        if ($resultCode -eq "267009" -or $resultCode -ieq "0x41301") {
          return "Running"
        }
        return "Ready"
      }
    }
  } catch {
  }

  return "Unknown"
}

function Get-KaijiBotListenerPids {
  param([int]$Port)
  $listenerPids = @()

  try {
    if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
      $listenerPids += Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { [int]$_.OwningProcess }
    }
  } catch {
  }

  if ($listenerPids.Count -eq 0) {
    try {
      $portPattern = [regex]::Escape(":$Port")
      $linePattern = "^\\s*TCP\\s+\\S+$portPattern\\s+\\S+\\s+LISTENING\\s+(\\d+)\\s*$"
      & netstat.exe -ano -p tcp 2>$null | ForEach-Object {
        if ($_ -match $linePattern) {
          $listenerPids += [int]$Matches[1]
        }
      }
    } catch {
    }
  }

  $listenerPids | Sort-Object -Unique
}

function Get-KaijiBotGatewayPids {
  # Everything of the gateway on this port: what listens on it, and the gateway processes that
  # have not come that far. /End ends the task's cmd.exe only; the node processes it started go
  # on booting (measured 2026-12-06), and a booting gateway has no listener yet.
  param([int]$Port)
  $pids = @(Get-KaijiBotListenerPids -Port $Port)
  try {
    $gatewayPattern = '${gatewayPortCommandLineRegexSource(port)}'
    $pids += @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -and $_.CommandLine -match $gatewayPattern } |
      ForEach-Object { [int]$_.ProcessId })
  } catch {
    Write-RestartLog "kaijibot restart could not list the gateway processes source=update error=$($_.Exception.Message)"
  }
  $pids | Sort-Object -Unique
}

function Invoke-KaijiBotStartupLauncher {
  $launcherPath = ${quotedTaskScriptPath}
  if (-not (Test-Path -LiteralPath $launcherPath)) {
    Write-RestartLog "kaijibot restart startup launcher missing source=update path=$launcherPath"
    return 1
  }

  try {
    Start-Process -FilePath $launcherPath -WindowStyle Hidden | Out-Null
    Write-RestartLog "kaijibot restart launched startup fallback source=update path=$launcherPath"
    return 0
  } catch {
    Write-RestartLog "kaijibot restart startup fallback failed source=update error=$($_.Exception.Message)"
    return 1
  }
}

$taskName = ${quotedTaskName}
$port = ${port}
$holdMarker = ${quotedHoldMarkerPath}
$stoppedMarker = ${quotedStoppedMarkerPath}
Write-RestartLog "kaijibot restart attempt source=update target=$taskName"

# The update held the watchdog back before it asked the gateway to stop; a slow stop must not
# outlive the hold.
try {
  if (Test-Path -LiteralPath $holdMarker) {
    (Get-Item -LiteralPath $holdMarker).LastWriteTimeUtc = [DateTime]::UtcNow
  }
} catch {
}

# /End is idempotent (exit 0 on a task that is not running), so it is always issued; reading the
# state first only added a locale-dependent way to skip it. It ends the task's cmd.exe and none
# of the node processes it started (measured 2026-12-06): the loop below is what reaches those.
$taskState = Get-KaijiBotScheduledTaskState -TaskName $taskName
$endStatus = Invoke-KaijiBotSchtasksWithTimeout -Arguments @("/End", "/TN", $taskName) -TimeoutSeconds 10
if ($endStatus -ne 0 -and $taskState -eq "Running") {
  Write-RestartLog "kaijibot restart schtasks end did not complete cleanly source=update status=$endStatus"
}

# Nothing of the gateway may be left when the task is started again: what /End left behind, or
# a second gateway the watchdog started meanwhile, would boot on beside the new instance and
# take the port from it. What is still there after 9 s is not leaving by itself: it is ended and
# listed again, because a gateway that is being started adds its second process a few seconds
# after the first.
for ($attempt = 1; $attempt -le 12; $attempt++) {
  $left = @(Get-KaijiBotGatewayPids -Port $port)
  if ($left.Count -eq 0) {
    break
  }

  if ($attempt -lt 10) {
    Start-Sleep -Seconds 1
    continue
  }

  foreach ($leftPid in $left) {
    try {
      Stop-Process -Id $leftPid -Force -ErrorAction SilentlyContinue
      # Stop-Process returns before the process is gone (measured 2026-12-07: a process read as
      # alive right after it was ended, and gone 300 ms later), so it gets a moment first.
      $leftProcess = Get-Process -Id $leftPid -ErrorAction SilentlyContinue
      if ($leftProcess) { $null = $leftProcess.WaitForExit(3000) }
      if (Get-Process -Id $leftPid -ErrorAction SilentlyContinue) {
        Write-RestartLog "kaijibot restart could not end leftover gateway process source=update pid=$leftPid"
      } else {
        Write-RestartLog "kaijibot restart ended leftover gateway process source=update pid=$leftPid"
      }
    } catch {
      Write-RestartLog "kaijibot restart failed to end leftover gateway process source=update pid=$leftPid error=$($_.Exception.Message)"
    }
  }
  Start-Sleep -Milliseconds 500
}
$left = @(Get-KaijiBotGatewayPids -Port $port)
if ($left.Count -gt 0) {
  Write-RestartLog "kaijibot restart gateway processes still alive before the start source=update pids=$($left -join ',')"
}

# The task is about to be started again: whatever a stop said before is over, and the watchdog
# goes back to work if what is started does not come up.
try {
  if (Test-Path -LiteralPath $stoppedMarker) {
    Remove-Item -LiteralPath $stoppedMarker -Force
    Write-RestartLog "kaijibot restart took a stop back source=update"
  }
} catch {
  Write-RestartLog "kaijibot restart could not take a stop back source=update error=$($_.Exception.Message)"
}

# schtasks /Run exits 0 even when the scheduler ignores the request (the task was still
# winding down), so the restart only counts as done once the task reports Running.
$runState = "Unknown"
for ($runAttempt = 1; $runAttempt -le 3; $runAttempt++) {
  $status = Invoke-KaijiBotSchtasksWithTimeout -Arguments @("/Run", "/TN", $taskName) -TimeoutSeconds 30
  for ($poll = 1; $poll -le 10; $poll++) {
    $runState = Get-KaijiBotScheduledTaskState -TaskName $taskName
    if ($runState -eq "Running") {
      break
    }
    Start-Sleep -Milliseconds 500
  }
  if ($runState -eq "Running") {
    break
  }
  Write-RestartLog "kaijibot restart run not started source=update state=$runState attempt=$runAttempt"
}
if ($runState -eq "Running") {
  Write-RestartLog "kaijibot restart done source=update"
} else {
  $status = Invoke-KaijiBotStartupLauncher
  if ($status -eq 0) {
    Write-RestartLog "kaijibot restart done source=update fallback=startup-launcher"
  } else {
    Write-RestartLog "kaijibot restart failed source=update status=$status state=$runState"
  }
}

# The watchdog goes back to work: the task runs again, or nothing could be started.
try {
  if (Test-Path -LiteralPath $holdMarker) { Remove-Item -LiteralPath $holdMarker -Force }
} catch {
  Write-RestartLog "kaijibot restart could not release the watchdog source=update error=$($_.Exception.Message)"
}

# Self-cleanup: delete script file and temp directory from within PowerShell.
# Get-Content -Raw read the file into memory, so the file handle is closed
# and Remove-Item can safely delete the .cmd wrapper. Retry handles AV locks.
$scriptFile = $env:KAIJIBOT_RESTART_SCRIPT
$scriptDir = $env:KAIJIBOT_RESTART_SCRIPT_DIR
if ($scriptFile) {
  foreach ($attempt in 1..3) {
    try {
      if (Test-Path -LiteralPath $scriptFile) {
        Remove-Item -LiteralPath $scriptFile -Force -ErrorAction Stop
      }
      break
    } catch {
      if ($attempt -lt 3) { Start-Sleep -Milliseconds 500 }
    }
  }
}
if ($scriptDir -and (Test-Path -LiteralPath $scriptDir)) {
  try { Remove-Item -LiteralPath $scriptDir -Force -Recurse } catch {}
}

exit $status
`;
    } else if (platform === "android") {
      const port =
        Number.isFinite(gatewayPort) && gatewayPort > 0 ? gatewayPort : DEFAULT_GATEWAY_PORT;
      filename = `kaijibot-restart-${timestamp}.sh`;
      scriptContent = `#!/bin/sh
# Standalone restart script for Termux/Android.
# Wait briefly to ensure file locks are released after update.
sleep 1
printf '[%s] kaijibot restart attempt source=update platform=android\\n' "$(date -u +%FT%TZ)" >&2
pkill -f 'kaijibot-gateway' 2>/dev/null
pkill -f 'kaijibot gateway' 2>/dev/null
sleep 2
if [ -f "$HOME/.kaijibot/start-gateway.sh" ]; then
  . "$HOME/.kaijibot/start-gateway.sh"
  status=0
  printf '[%s] kaijibot restart done source=update via=start-gateway.sh\\n' "$(date -u +%FT%TZ)" >&2
else
  termux-wake-lock 2>/dev/null
  nohup kaijibot gateway --port ${port} >> "$HOME/.kaijibot/gateway.log" 2>&1 &
  status=0
  printf '[%s] kaijibot restart done source=update via=nohup port=${port}\\n' "$(date -u +%FT%TZ)" >&2
fi
# Self-cleanup
script_dir=$(dirname "$0")
rm -f "$0"
rmdir "$script_dir" 2>/dev/null || true
exit "$status"
`;
    } else {
      return null;
    }

    const scriptDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-restart-"));
    const scriptPath = path.join(scriptDir, filename);
    try {
      await fs.writeFile(scriptPath, scriptContent, { mode: 0o755, flag: "wx" });
    } catch (error) {
      await fs.rm(scriptDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    return scriptPath;
  } catch {
    // If we can't write the script, we'll fall back to the standard restart method
    return null;
  }
}

/**
 * Executes the prepared restart script as a **detached** process.
 *
 * The script must outlive the CLI process because the CLI itself is part
 * of the service being restarted — `systemctl restart` / `launchctl
 * kickstart -k` will terminate the current process tree.  Using
 * `spawn({ detached: true })` + `unref()` ensures the script survives
 * the parent's exit.
 *
 * Resolves immediately after spawning; the script runs independently.
 */
export async function runRestartScript(scriptPath: string): Promise<void> {
  const isWindows = process.platform === "win32";
  const file = isWindows ? "cmd.exe" : "/bin/sh";
  const args = isWindows ? ["/d", "/s", "/c", quoteCmdScriptArg(scriptPath)] : [scriptPath];

  try {
    const child = spawn(file, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Restart script spawn is best-effort; update must not crash here.
  }
}

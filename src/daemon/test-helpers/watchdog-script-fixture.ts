import { buildWatchdogCmdScript } from "../schtasks.js";

// The watchdog script of version 2026.12.6-1. An update run by that version puts it there with
// `gateway install`, at the end of a refresh that is killed after three minutes, so it is what
// is on disk when that refresh did not get that far (measured 2026-12-07 on a zh-CN Windows
// 11). It knows neither the restart hold nor the stopped marker.
export function publishedWatchdogScript(env: Record<string, string>, taskName: string): string {
  const logDirLine = buildWatchdogCmdScript(env)
    .split("\r\n")
    .find((line) => line.startsWith('set "LOGDIR='));
  if (!logDirLine) {
    throw new Error("the watchdog script names no log directory");
  }
  return [
    "@echo off",
    "rem KaijiBot Gateway Watchdog - checks if gateway is running",
    "setlocal",
    "",
    logDirLine,
    'if not exist "%LOGDIR%" mkdir "%LOGDIR%"',
    'set "LOGFILE=%LOGDIR%\\watchdog.log"',
    "",
    `powershell -NoProfile -Command "if (Get-CimInstance Win32_Process -Filter \\"Name='node.exe'\\" | Where-Object { $_.CommandLine -match 'kaijibot.*gateway' }) { exit 0 } else { exit 1 }"`,
    "if errorlevel 1 (",
    '    echo [%date% %time%] Gateway not running, triggering restart ^>^> "%LOGFILE%"',
    `    schtasks /run /tn "${taskName}"`,
    ") else (",
    '    echo [%date% %time%] Gateway is running ^>^> "%LOGFILE%"',
    ")",
    "endlocal",
    "",
  ].join("\r\n");
}

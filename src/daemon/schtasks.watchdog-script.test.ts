import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveWatchdogHandoffPath,
  WATCHDOG_HANDOFF_FILENAME,
  WATCHDOG_HANDOFF_HOLD_TTL_MS,
  WATCHDOG_RESTART_HOLD_TTL_MS,
  WATCHDOG_RESTART_MARKER_FILENAME,
  WATCHDOG_STOPPED_MARKER_FILENAME,
} from "../infra/watchdog-guard.js";
import { buildWatchdogCmdScript } from "./schtasks.js";

// Measured 2026-12-06 on a zh-CN Windows 11: a watchdog tick between the gateway's exit and the
// restart script's /Run started a second instance. The script goes by two markers and the
// restart handoff before it looks at the processes, and it only logs what it did (its log line
// used to be printed with the redirection escaped, so the log never existed).
describe("buildWatchdogCmdScript", () => {
  let stateDir: string;
  let env: Record<string, string>;

  beforeEach(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-watchdog-script-"));
    env = { USERPROFILE: stateDir, KAIJIBOT_PROFILE: "default" };
  });

  afterEach(async () => {
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  function lines(envOverrides: Record<string, string> = {}): string[] {
    return buildWatchdogCmdScript({ ...env, ...envOverrides }).split("\r\n");
  }

  function decision(envOverrides: Record<string, string> = {}): string {
    return (
      lines(envOverrides).find((line) => line.startsWith("powershell -NoProfile -Command ")) ?? ""
    );
  }

  const HELD_RESTART = "Write-Output 'held: restart'; exit 0";

  it("reads the state dir through a variable and names the task it starts", () => {
    const script = lines();
    expect(script).toContain(
      `set "KAIJIBOT_WATCHDOG_STATE_DIR=${path.join(stateDir, ".kaijibot")}"`,
    );
    expect(script.join("\n")).toContain('    schtasks /run /tn "KaijiBot Gateway"');
  });

  it("asks one PowerShell to decide: stopped, a restart in progress, then the processes", () => {
    const check = decision();
    const stopped = check.indexOf(
      `if (Test-Path -LiteralPath $stopped) { Write-Output 'held: stopped'; exit 0 }`,
    );
    // What comes before each "held: restart" names the file that one goes by.
    const [upToMarker, markerToHandoff, afterHandoff] = check.split(HELD_RESTART);
    const processes = check.indexOf("Get-CimInstance Win32_Process -Filter");
    expect(stopped).toBeGreaterThan(0);
    expect(check).toContain(`Join-Path $dir '${WATCHDOG_STOPPED_MARKER_FILENAME}'`);
    expect(check).toContain(`Join-Path $dir '${WATCHDOG_RESTART_MARKER_FILENAME}'`);
    expect(upToMarker).toContain("'held: stopped'; exit 0");
    expect(upToMarker).not.toContain("(Get-Item -LiteralPath $handoff)");
    // The marker, then the handoff: each only while it is younger than its own window.
    expect(upToMarker).toContain("(Get-Item -LiteralPath $restart).LastWriteTimeUtc -gt");
    expect(upToMarker).toContain(`AddSeconds(-${WATCHDOG_RESTART_HOLD_TTL_MS / 1000})`);
    expect(markerToHandoff).toContain("(Get-Item -LiteralPath $handoff).LastWriteTimeUtc -gt");
    expect(markerToHandoff).toContain(`AddSeconds(-${WATCHDOG_HANDOFF_HOLD_TTL_MS / 1000})`);
    expect(markerToHandoff).not.toContain("Get-CimInstance");
    expect(afterHandoff).toContain("'running'; exit 0");
    // The process check is the one the watchdog always had.
    expect(afterHandoff).toContain("Where-Object { $_.CommandLine -match 'kaijibot.*gateway' }");
    expect(afterHandoff.endsWith("Write-Output 'down'; exit 1\"")).toBe(true);
    expect(processes).toBeGreaterThan(check.lastIndexOf(HELD_RESTART));
  });

  // Measured 2026-12-06 on the real host: with those quotes plain, PowerShell read
  // `Name='node.exe'` without them, the query failed, and the script said "down" and started the
  // task while the gateway was running. cmd.exe hands the text on as it is, and PowerShell
  // reads \" as a quote inside the command.
  it("keeps the quotes of the process query escaped on their way to PowerShell", () => {
    const line = lines().find((text) => text.startsWith("powershell -NoProfile -Command ")) ?? "";

    expect(line).toContain(
      String.raw`-Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'kaijibot.*gateway' }`,
    );
    // Only the two around the whole command are plain.
    expect(line.match(/(?<!\\)"/g)).toHaveLength(2);
  });

  // An update command from before the markers writes the handoff and nothing else, and it is
  // that update which puts this script in place.
  it("reads the handoff from where every restart writes it, which need not be the markers' dir", () => {
    const otherHome = path.join(stateDir, "elsewhere");
    const handoff = path.join(otherHome, ".kaijibot", WATCHDOG_HANDOFF_FILENAME);

    expect(decision({ KAIJIBOT_HOME: otherHome })).toContain(
      "$handoff = $env:KAIJIBOT_WATCHDOG_HANDOFF",
    );
    expect(lines({ KAIJIBOT_HOME: otherHome })).toContain(
      `set "KAIJIBOT_WATCHDOG_HANDOFF=${handoff}"`,
    );
    expect(resolveWatchdogHandoffPath({ USERPROFILE: stateDir, KAIJIBOT_HOME: otherHome })).toBe(
      handoff,
    );
  });

  it("starts the gateway only when PowerShell says nothing is running", () => {
    const script = lines();
    const trigger = script.indexOf("if errorlevel 1 (");
    expect(trigger).toBeGreaterThan(
      script.findIndex((line) => line.startsWith("powershell -NoProfile -Command ")),
    );
    expect(script.slice(trigger)).toEqual([
      "if errorlevel 1 (",
      '    >> "%LOGFILE%" echo [%date% %time%] Gateway not running, triggering restart',
      '    schtasks /run /tn "KaijiBot Gateway"',
      ")",
      "endlocal",
      "",
    ]);
  });

  it("appends what it did to the log, and keeps a per-minute line out of it", () => {
    const script = lines();
    expect(script).toContain(`set "LOGDIR=${path.join(stateDir, ".kaijibot", "logs")}"`);
    expect(script).toContain('set "LOGFILE=%LOGDIR%\\watchdog.log"');
    // The redirection used to be escaped, so the line went to a console nobody sees.
    expect(script.join("\n")).not.toContain("^>^>");
    expect(script.join("\n")).not.toContain("Gateway is running");
  });

  it("escapes what cmd would read as its own syntax in the paths", () => {
    const script = buildWatchdogCmdScript({
      USERPROFILE: stateDir,
      KAIJIBOT_STATE_DIR: "D:\\users\\a%TEMP%b^c!d",
    });
    expect(script).toContain('set "KAIJIBOT_WATCHDOG_STATE_DIR=D:\\users\\a%%TEMP%%b^^c^!d"');
    // The handoff's path goes through the same escaping.
    const dir = path.join(stateDir, "a%b^c!d");
    const withDir = buildWatchdogCmdScript({ USERPROFILE: stateDir, KAIJIBOT_STATE_DIR: dir });
    expect(withDir).toContain(
      `set "KAIJIBOT_WATCHDOG_HANDOFF=${dir.replace(/[%^!]/g, (char) => (char === "%" ? "%%" : `^${char}`))}${path.sep}${WATCHDOG_HANDOFF_FILENAME}"`,
    );
  });
});

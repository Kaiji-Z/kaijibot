import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { gatewayPortCommandLineRegexSource } from "../../infra/gateway-port-pattern.js";
import { prepareRestartScript, runRestartScript } from "./restart-helper.js";

vi.mock("node:child_process", async () => {
  const { mockNodeBuiltinModule } = await import("../../../test/helpers/node-builtin-mocks.js");
  return mockNodeBuiltinModule(
    () => vi.importActual<typeof import("node:child_process")>("node:child_process"),
    {
      spawn: vi.fn(),
    },
  );
});

describe("restart-helper", () => {
  const originalPlatform = process.platform;
  const originalGetUid = process.getuid;

  async function prepareAndReadScript(env: Record<string, string>, gatewayPort = 18789) {
    const scriptPath = await prepareRestartScript(env, gatewayPort);
    expect(scriptPath).toBeTruthy();
    const content = await fs.readFile(scriptPath!, "utf-8");
    return { scriptPath: scriptPath!, content };
  }

  async function cleanupScript(scriptPath: string) {
    await fs.unlink(scriptPath);
  }

  function expectWindowsRestartWaitOrdering(content: string, _port = 18789) {
    expect(content).toContain("# POWERSHELL");
    expect(content).toContain("Invoke-KaijiBotSchtasksWithTimeout");
    expect(content).toContain("Get-KaijiBotListenerPids");
    expect(content).toContain("Start-Sleep -Seconds 2");
    expect(content).toContain("Get-NetTCPConnection");
    expect(content).not.toContain("timeout /t 3 /nobreak >nul");
    // Cleanup is done in PowerShell, not CMD — no CMD del/rmdir after PS invocation.
    expect(content).toContain("Remove-Item -LiteralPath $scriptFile");
    expect(content).toContain("Remove-Item -LiteralPath $scriptDir");
    expect(content).not.toContain('del "%~f0"');
    expect(content).not.toContain('rmdir "%KAIJIBOT_RESTART_SCRIPT_DIR%"');
    // CMD section should only have exit /b, not exit /b %status%
    expect(content).toContain("exit /b %ERRORLEVEL%");
    expect(content).not.toContain("exit /b %status%");
  }

  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    process.getuid = originalGetUid;
  });

  describe("prepareRestartScript", () => {
    it("creates a systemd restart script on Linux", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "default",
      });
      expect(scriptPath.endsWith(".sh")).toBe(true);
      expect(content).toContain("#!/bin/sh");
      expect(content).toContain("systemctl --user restart 'kaijibot-gateway.service'");
      // Script should self-cleanup
      expect(content).toContain('rm -f "$0"');
      await cleanupScript(scriptPath);
    });

    it("uses KAIJIBOT_SYSTEMD_UNIT override for systemd scripts", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "default",
        KAIJIBOT_SYSTEMD_UNIT: "custom-gateway",
      });
      expect(content).toContain("systemctl --user restart 'custom-gateway.service'");
      await cleanupScript(scriptPath);
    });

    it("creates a launchd restart script on macOS", async () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      process.getuid = () => 501;

      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "default",
      });
      expect(scriptPath.endsWith(".sh")).toBe(true);
      expect(content).toContain("#!/bin/sh");
      expect(content).toContain("launchctl kickstart -k 'gui/501/ai.kaijibot.gateway'");
      // Should clear disabled state and fall back to bootstrap when kickstart fails.
      expect(content).toContain("launchctl enable 'gui/501/ai.kaijibot.gateway'");
      expect(content).toContain("launchctl bootstrap 'gui/501'");
      expect(content).toContain('rm -f "$0"');
      await cleanupScript(scriptPath);
    });

    it("uses KAIJIBOT_LAUNCHD_LABEL override on macOS", async () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      process.getuid = () => 501;

      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "default",
        KAIJIBOT_LAUNCHD_LABEL: "com.custom.kaijibot",
      });
      expect(content).toContain("launchctl kickstart -k 'gui/501/com.custom.kaijibot'");
      await cleanupScript(scriptPath);
    });

    it("creates a schtasks restart script on Windows", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });

      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "default",
      });
      expect(scriptPath.endsWith(".cmd")).toBe(true);
      expect(content).toContain("@echo off");
      expect(content).toContain("# POWERSHELL");
      expect(content).toContain("Invoke-KaijiBotSchtasksWithTimeout");
      expectWindowsRestartWaitOrdering(content);
      await cleanupScript(scriptPath);
    });

    it("uses KAIJIBOT_WINDOWS_TASK_NAME override on Windows", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });

      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "default",
        KAIJIBOT_WINDOWS_TASK_NAME: "KaijiBot Gateway (custom)",
      });
      expect(content).toContain("'KaijiBot Gateway (custom)'");
      expectWindowsRestartWaitOrdering(content);
      await cleanupScript(scriptPath);
    });

    it("uses passed gateway port for port polling on Windows", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const customPort = 9999;

      const { scriptPath, content } = await prepareAndReadScript(
        {
          KAIJIBOT_PROFILE: "default",
        },
        customPort,
      );
      expect(content).toContain(`$port = ${customPort}`);
      expectWindowsRestartWaitOrdering(content, customPort);
      await cleanupScript(scriptPath);
    });

    // Measured on a zh-CN Windows 11 (npm install, Scheduled Task gateway): the detached
    // script read the task state through an English "Status:" regex, could skip /End, issued
    // a /Run the scheduler ignored (0x800710E0) and logged "restart done" without a restart.
    it("stops the task unconditionally and only reports done once the task is Running", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });

      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "default",
      });

      expect(content).toContain(
        'Invoke-KaijiBotSchtasksWithTimeout -Arguments @("/End", "/TN", $taskName) -TimeoutSeconds 10',
      );
      expect(content).not.toContain("skipped schtasks end");
      expect(content).not.toContain('if ($taskState -eq "Running")');
      // Locale-independent state fallback: the verbose listing's bare numeric result.
      expect(content).toContain('-match ":\\s*(0x[0-9a-fA-F]+|-?\\d+)\\s*$"');
      expect(content).not.toContain("Status:");
      // /Run exits 0 even when ignored, so Running is verified (with retries) before "done".
      expect(content).toContain("for ($runAttempt = 1; $runAttempt -le 3; $runAttempt++)");
      expect(content).toContain("kaijibot restart run not started");
      // Windows PowerShell 5.1 reads a BOM-less script as ANSI; non-ASCII paths need UTF8.
      expect(content).toContain("Get-Content -Raw -Encoding UTF8 -LiteralPath $p");
      await cleanupScript(scriptPath);
    });

    // Measured 2026-12-06 on a zh-CN Windows 11: `schtasks /End` ended the task's cmd.exe and
    // none of the node processes it started, and a second gateway the watchdog had started in
    // the gap of the restart went on booting and took the port from the instance the script
    // started. What listens on the port did not find it: a booting gateway has no listener.
    it("ends every gateway of the port before the task is started again, and lets the watchdog go", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const stateDir = path.join(os.tmpdir(), "kaijibot-restart-state with spaces");
      const port = 18997;

      const { scriptPath, content } = await prepareAndReadScript(
        { KAIJIBOT_PROFILE: "default", KAIJIBOT_STATE_DIR: stateDir },
        port,
      );

      expect(content).toContain("function Get-KaijiBotGatewayPids");
      expect(content).toContain(`$gatewayPattern = '${gatewayPortCommandLineRegexSource(port)}'`);
      expect(content).toContain("-Filter \"Name='node.exe'\"");
      expect(content).toContain("$left = @(Get-KaijiBotGatewayPids -Port $port)");
      expect(content).not.toContain("$listeners = @(Get-KaijiBotListenerPids -Port $port)");
      expect(content).toContain(
        "kaijibot restart ended leftover gateway process source=update pid=$leftPid",
      );
      const attempt = content.indexOf("kaijibot restart attempt source=update");
      const end = content.indexOf(
        'Invoke-KaijiBotSchtasksWithTimeout -Arguments @("/End", "/TN", $taskName)',
      );
      const leftovers = content.indexOf("$left = @(Get-KaijiBotGatewayPids -Port $port)");
      const run = content.indexOf(
        'Invoke-KaijiBotSchtasksWithTimeout -Arguments @("/Run", "/TN", $taskName)',
      );
      expect([attempt, end, leftovers, run].every((index) => index > 0)).toBe(true);
      expect(leftovers).toBeGreaterThan(end);
      expect(run).toBeGreaterThan(leftovers);

      // The update held the watchdog before it asked the gateway to stop; the hold is freshened
      // when the script starts and released once the task runs again or nothing could be started.
      expect(content).toContain(
        `$holdMarker = '${path.join(stateDir, "gateway-watchdog-hold-restart")}'`,
      );
      const freshen = content.indexOf(
        "(Get-Item -LiteralPath $holdMarker).LastWriteTimeUtc = [DateTime]::UtcNow",
      );
      const release = content.lastIndexOf("Remove-Item -LiteralPath $holdMarker -Force");
      expect(freshen).toBeGreaterThan(attempt);
      expect(freshen).toBeLessThan(end);
      expect(release).toBeGreaterThan(run);

      // A stop that came before the update is over once the gateway is started again: if that
      // start fails, the watchdog must not still be holding back for the old stop.
      expect(content).toContain(
        `$stoppedMarker = '${path.join(stateDir, "gateway-watchdog-hold-stopped")}'`,
      );
      const takeBack = content.indexOf("Remove-Item -LiteralPath $stoppedMarker -Force");
      expect(takeBack).toBeGreaterThan(leftovers);
      expect(takeBack).toBeLessThan(run);
      expectWindowsRestartWaitOrdering(content, port);
      await cleanupScript(scriptPath);
    });

    it("launches the configured task script as the Startup fallback", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const stateDir = path.join(os.tmpdir(), "kaiji-state with spaces");

      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "default",
        KAIJIBOT_STATE_DIR: stateDir,
      });

      expect(content).toContain(`$launcherPath = '${path.join(stateDir, "gateway.cmd")}'`);
      expect(content).not.toContain("Join-Path $env:USERPROFILE");
      await cleanupScript(scriptPath);
    });

    it("uses custom profile in service names", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "production",
      });
      expect(content).toContain("kaijibot-gateway-production.service");
      await cleanupScript(scriptPath);
    });

    it("uses custom profile in macOS launchd label", async () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      process.getuid = () => 502;

      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "staging",
      });
      expect(content).toContain("gui/502/ai.kaijibot.staging");
      await cleanupScript(scriptPath);
    });

    it("uses custom profile in Windows task name", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });

      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "production",
      });
      expect(content).toContain("'KaijiBot Gateway (production)'");
      expectWindowsRestartWaitOrdering(content);
      await cleanupScript(scriptPath);
    });

    it("returns null for unsupported platforms", async () => {
      Object.defineProperty(process, "platform", { value: "aix" });
      const scriptPath = await prepareRestartScript({});
      expect(scriptPath).toBeNull();
    });

    it("returns null when script creation fails", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const writeFileSpy = vi
        .spyOn(fs, "writeFile")
        .mockRejectedValueOnce(new Error("simulated write failure"));

      const scriptPath = await prepareRestartScript({
        KAIJIBOT_PROFILE: "default",
      });

      expect(scriptPath).toBeNull();
      writeFileSpy.mockRestore();
    });

    it("escapes single quotes in profile names for shell scripts", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const { scriptPath, content } = await prepareAndReadScript({
        KAIJIBOT_PROFILE: "it's-a-test",
      });
      // Single quotes should be escaped with '\'' pattern
      expect(content).not.toContain("it's");
      expect(content).toContain("it'\\''s");
      await cleanupScript(scriptPath);
    });

    it("expands HOME in plist path instead of leaving literal $HOME", async () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      process.getuid = () => 501;

      const { scriptPath, content } = await prepareAndReadScript({
        HOME: "/Users/testuser",
        KAIJIBOT_PROFILE: "default",
      });
      // The plist path must contain the resolved home dir, not literal $HOME
      expect(content).toMatch(/[\\/]Users[\\/]testuser[\\/]Library[\\/]LaunchAgents[\\/]/);
      expect(content).not.toContain("$HOME");
      await cleanupScript(scriptPath);
    });

    it("prefers env parameter HOME over process.env.HOME for plist path", async () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      process.getuid = () => 502;

      const { scriptPath, content } = await prepareAndReadScript({
        HOME: "/Users/envhome",
        KAIJIBOT_PROFILE: "default",
      });
      expect(content).toMatch(/[\\/]Users[\\/]envhome[\\/]Library[\\/]LaunchAgents[\\/]/);
      await cleanupScript(scriptPath);
    });

    it("shell-escapes the label in the plist path on macOS", async () => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      process.getuid = () => 501;

      const { scriptPath, content } = await prepareAndReadScript({
        HOME: "/Users/testuser",
        KAIJIBOT_LAUNCHD_LABEL: "ai.kaijibot.it's-a-test",
      });
      // The plist path must also shell-escape the label to prevent injection
      expect(content).toContain("ai.kaijibot.it'\\''s-a-test.plist");
      await cleanupScript(scriptPath);
    });

    it("rejects unsafe batch profile names on Windows", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const scriptPath = await prepareRestartScript({
        KAIJIBOT_PROFILE: "test&whoami",
      });

      expect(scriptPath).toBeNull();
    });
  });

  describe("runRestartScript", () => {
    it("spawns the script as a detached process on Linux", async () => {
      Object.defineProperty(process, "platform", { value: "linux" });
      const scriptPath = "/tmp/fake-script.sh";
      const mockChild = { on: vi.fn(), unref: vi.fn() };
      vi.mocked(spawn).mockReturnValue(mockChild as unknown as ChildProcess);

      await runRestartScript(scriptPath);

      expect(spawn).toHaveBeenCalledWith("/bin/sh", [scriptPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      expect(mockChild.unref).toHaveBeenCalled();
    });

    it("uses cmd.exe on Windows", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const scriptPath = "C:\\Temp\\fake-script.cmd";
      const mockChild = { on: vi.fn(), unref: vi.fn() };
      vi.mocked(spawn).mockReturnValue(mockChild as unknown as ChildProcess);

      await runRestartScript(scriptPath);

      expect(spawn).toHaveBeenCalledWith("cmd.exe", ["/d", "/s", "/c", scriptPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      expect(mockChild.unref).toHaveBeenCalled();
    });

    it("quotes cmd.exe /c paths with metacharacters on Windows", async () => {
      Object.defineProperty(process, "platform", { value: "win32" });
      const scriptPath = "C:\\Temp\\me&(ow)\\fake-script.cmd";
      const quotedPath = `"${scriptPath.replace(/"/g, '\\"').replace(/%/g, "%%").replace(/!/g, "^!")}"`;
      const mockChild = { on: vi.fn(), unref: vi.fn() };
      vi.mocked(spawn).mockReturnValue(mockChild as unknown as ChildProcess);

      await runRestartScript(scriptPath);

      expect(spawn).toHaveBeenCalledWith("cmd.exe", ["/d", "/s", "/c", quotedPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
    });
  });
});

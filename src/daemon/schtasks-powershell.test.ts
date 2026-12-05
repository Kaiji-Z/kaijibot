import { describe, expect, it } from "vitest";
import {
  buildRegisterScheduledTaskScript,
  buildUpdateScheduledTaskActionScript,
  buildUpdateScheduledTaskSettingsScript,
  registerScheduledTaskViaPowerShell,
  updateScheduledTaskActionViaPowerShell,
  updateScheduledTaskSettingsViaPowerShell,
} from "./schtasks-powershell.js";

describe("ScheduledTasks PowerShell scripts", () => {
  it("registers a per-user logon trigger without the schtasks defaults that stop a gateway", () => {
    const script = buildRegisterScheduledTaskScript({
      taskName: "KaijiBot Gateway",
      scriptPath: "C:\\Users\\kaiji\\.kaijibot\\gateway.cmd",
      taskUser: "KAIJILENOVO\\kaiji",
    });

    expect(script).toContain(
      "New-ScheduledTaskAction -Execute 'C:\\Users\\kaiji\\.kaijibot\\gateway.cmd'",
    );
    expect(script).toContain("New-ScheduledTaskTrigger -AtLogOn -User 'KAIJILENOVO\\kaiji'");
    // schtasks-created tasks default to PT72H and stop on battery power.
    expect(script).toContain("-ExecutionTimeLimit ([TimeSpan]::Zero)");
    expect(script).toContain("-AllowStartIfOnBatteries -DontStopIfGoingOnBatteries");
    expect(script).toContain(
      "Register-ScheduledTask -TaskName 'KaijiBot Gateway' -Action $action -Trigger $trigger -Settings $settings -Force",
    );
  });

  it("omits the trigger user and escapes single quotes", () => {
    const script = buildRegisterScheduledTaskScript({
      taskName: "Kaiji's Gateway",
      scriptPath: "C:\\gw\\it's.cmd",
    });

    expect(script).toContain("New-ScheduledTaskTrigger -AtLogOn\r\n");
    expect(script).toContain("-TaskName 'Kaiji''s Gateway'");
    expect(script).toContain("-Execute 'C:\\gw\\it''s.cmd'");
  });

  it("updates settings without touching the principal", () => {
    const script = buildUpdateScheduledTaskSettingsScript("KaijiBot Gateway");

    expect(script).toContain("Set-ScheduledTask -TaskName 'KaijiBot Gateway' -Settings $settings");
    expect(script).toContain("-ExecutionTimeLimit ([TimeSpan]::Zero)");
    expect(script).not.toContain("Register-ScheduledTask");
    expect(script).not.toContain("New-ScheduledTaskAction");
  });

  it("updates the action without a password prompt", () => {
    const script = buildUpdateScheduledTaskActionScript({
      taskName: "KaijiBot Gateway",
      scriptPath: "C:\\Users\\kaiji\\.kaijibot\\gateway.cmd",
    });

    expect(script).toContain("Set-ScheduledTask -TaskName 'KaijiBot Gateway' -Action $action");
    expect(script).not.toContain("-Settings");
    expect(script).not.toContain("-User");
  });
});

describe("ScheduledTasks PowerShell results", () => {
  const scriptPath = "C:\\gw\\gateway.cmd";

  it("accepts a run that printed the OK marker with exit code 0", async () => {
    await expect(
      registerScheduledTaskViaPowerShell(
        { taskName: "KaijiBot Gateway", scriptPath },
        async () => ({ code: 0, stdout: "KAIJIBOT_TASK_OK\r\n", stderr: "", timedOut: false }),
      ),
    ).resolves.toEqual({ ok: true });
  });

  // Verbatim zh-CN message: "拒绝访问" (access is denied).
  it("surfaces the PowerShell error text on failure", async () => {
    await expect(
      registerScheduledTaskViaPowerShell(
        { taskName: "KaijiBot Gateway", scriptPath },
        async () => ({
          code: 1,
          stdout: "KAIJIBOT_TASK_ERR 拒绝访问。\r\n",
          stderr: "",
          timedOut: false,
        }),
      ),
    ).resolves.toEqual({ ok: false, reason: "failed", detail: "拒绝访问。" });
  });

  it("reports a missing PowerShell as not available", async () => {
    await expect(
      updateScheduledTaskSettingsViaPowerShell("KaijiBot Gateway", async () => ({
        code: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        spawnError: "spawn powershell.exe ENOENT",
      })),
    ).resolves.toMatchObject({ ok: false, reason: "not-available" });
  });

  it("reports a run without PowerShell support as unsupported", async () => {
    await expect(
      updateScheduledTaskActionViaPowerShell(
        { taskName: "KaijiBot Gateway", scriptPath },
        async () => null,
      ),
    ).resolves.toMatchObject({ ok: false, reason: "unsupported-platform" });
  });

  it("reports a timed-out run as a failure", async () => {
    await expect(
      registerScheduledTaskViaPowerShell(
        { taskName: "KaijiBot Gateway", scriptPath },
        async () => ({ code: null, stdout: "", stderr: "", timedOut: true }),
      ),
    ).resolves.toMatchObject({ ok: false, reason: "failed" });
  });
});

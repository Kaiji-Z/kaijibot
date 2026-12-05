import { beforeEach, describe, expect, it, vi } from "vitest";
import { execSchtasks } from "./schtasks-exec.js";

const runCommandWithTimeout = vi.hoisted(() => vi.fn());

vi.mock("../process/exec.js", () => ({
  runCommandWithTimeout: (...args: unknown[]) => runCommandWithTimeout(...args),
}));

beforeEach(() => {
  runCommandWithTimeout.mockReset();
});

describe("execSchtasks", () => {
  it("runs schtasks with bounded timeouts", async () => {
    runCommandWithTimeout.mockResolvedValue({
      stdout: "ok",
      stderr: "",
      code: 0,
      signal: null,
      killed: false,
      termination: "exit",
    });

    await expect(execSchtasks(["/Query"])).resolves.toEqual({
      stdout: "ok",
      stderr: "",
      code: 0,
    });
    expect(runCommandWithTimeout).toHaveBeenCalledWith(["schtasks", "/Query"], {
      timeoutMs: 15_000,
      noOutputTimeoutMs: 5_000,
      input: "",
    });
  });

  // Measured on zh-CN Windows 11: `schtasks /Change` on an interactive task prints
  // "请输入 <user> 的密码:" and waits on stdin. With stdin inherited from the user's
  // terminal an unattended `kaijibot update` blocks on that prompt (then dies by the
  // no-output timeout); with EOF schtasks warns and applies the change.
  it("closes stdin so schtasks cannot block on a password prompt", async () => {
    runCommandWithTimeout.mockResolvedValue({
      stdout: "",
      stderr: "",
      code: 0,
      signal: null,
      killed: false,
      termination: "exit",
    });

    await execSchtasks(["/Change", "/TN", "KaijiBot Gateway"]);

    const options = runCommandWithTimeout.mock.calls[0]?.[1] as { input?: string };
    expect(options.input).toBe("");
  });

  it("maps a timeout into a non-zero schtasks result", async () => {
    runCommandWithTimeout.mockResolvedValue({
      stdout: "",
      stderr: "",
      code: null,
      signal: "SIGTERM",
      killed: true,
      termination: "timeout",
    });

    await expect(execSchtasks(["/Create"])).resolves.toEqual({
      stdout: "",
      stderr: "schtasks timed out after 15000ms",
      code: 124,
    });
  });
});

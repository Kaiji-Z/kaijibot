import fs from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quoteCmdScriptArg } from "./cmd-argv.js";
import "./test-helpers/schtasks-base-mocks.js";
import {
  classifyMissingScheduledTaskQuery,
  installScheduledTask,
  installWatchdogTask,
  parseSchtasksCsvTaskNames,
  resolveTaskScriptPath,
  startScheduledTaskVerified,
} from "./schtasks.js";
import {
  resetSchtasksBaseMocks,
  schtasksCalls,
  schtasksResponses,
  withWindowsEnv,
} from "./test-helpers/schtasks-fixtures.js";
import { powerShellTaskMocks } from "./test-helpers/schtasks-powershell-mocks.js";

const childUnref = vi.hoisted(() => vi.fn());
const spawn = vi.hoisted(() => vi.fn(() => ({ unref: childUnref })));

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return { ...actual, spawn };
});

const NOT_REGISTERED = { code: 1, stdout: "", stderr: "not found" };
// What `schtasks` printed on a zh-CN Windows 11 for a denied ONLOGON create, once the
// CP936 bytes were decoded as UTF-8 (the pre-fix runner): "错误: 拒绝访问。" as mojibake.
const ZH_CN_DENIED_AS_UTF8 = "错误: 拒绝访问。";

function collectStdout() {
  const stdout = new PassThrough();
  let printed = "";
  stdout.on("data", (chunk) => {
    printed += String(chunk);
  });
  return { stdout, printed: () => printed };
}

beforeEach(() => {
  resetSchtasksBaseMocks();
  spawn.mockClear();
  delete process.env.KAIJIBOT_WINDOWS_SERVICE_LEGACY;
});

afterEach(() => {
  delete process.env.KAIJIBOT_WINDOWS_SERVICE_LEGACY;
  vi.restoreAllMocks();
});

describe("Scheduled Task registration order", () => {
  it("registers through PowerShell first and does not call schtasks /Create", async () => {
    await withWindowsEnv("kaijibot-win-ps-first-", async ({ env }) => {
      schtasksResponses.push({ code: 0, stdout: "", stderr: "" }, NOT_REGISTERED);
      powerShellTaskMocks.register.mockResolvedValue({ ok: true });
      const { stdout, printed } = collectStdout();

      await installScheduledTask({
        env,
        stdout,
        programArguments: ["node", "gateway.js", "--port", "18789"],
        environment: { KAIJIBOT_GATEWAY_PORT: "18789" },
      });

      const scriptPath = resolveTaskScriptPath(env);
      expect(powerShellTaskMocks.register).toHaveBeenCalledWith({
        taskName: "KaijiBot Gateway",
        scriptPath,
        taskUser: null,
      });
      // The watchdog task is still created through schtasks after the gateway task.
      expect(schtasksCalls.slice(0, 3)).toEqual([
        ["/Query"],
        ["/Query", "/TN", "KaijiBot Gateway"],
        ["/Run", "/TN", "KaijiBot Gateway"],
      ]);
      expect(printed()).toContain("Installed Scheduled Task");
    });
  });

  it("falls back to schtasks /Create when PowerShell cannot register, then refreshes the settings", async () => {
    await withWindowsEnv("kaijibot-win-ps-second-", async ({ env }) => {
      schtasksResponses.push({ code: 0, stdout: "", stderr: "" }, NOT_REGISTERED, {
        code: 0,
        stdout: "SUCCESS: ...",
        stderr: "",
      });
      powerShellTaskMocks.register.mockResolvedValue({
        ok: false,
        reason: "failed",
        detail: "拒绝访问。",
      });
      const { stdout, printed } = collectStdout();

      await installScheduledTask({
        env,
        stdout,
        programArguments: ["node", "gateway.js", "--port", "18789"],
        environment: { KAIJIBOT_GATEWAY_PORT: "18789" },
      });

      expect(schtasksCalls.slice(0, 4)).toEqual([
        ["/Query"],
        ["/Query", "/TN", "KaijiBot Gateway"],
        expect.arrayContaining(["/Create", "/TN", "KaijiBot Gateway"]),
        ["/Run", "/TN", "KaijiBot Gateway"],
      ]);
      // The test host is not Windows, so the schtasks /Create stays plain: no /RU + /NP + /IT.
      expect(schtasksCalls[2]).not.toContain("/IT");
      // A schtasks-created task keeps the 72h limit and stop-on-battery defaults.
      expect(powerShellTaskMocks.updateSettings).toHaveBeenCalledWith("KaijiBot Gateway");
      expect(printed()).toContain("Installed Scheduled Task");
    });
  });

  it("installs the Startup-folder launcher when every registration fails, whatever the wording", async () => {
    await withWindowsEnv("kaijibot-win-ps-fallback-", async ({ env }) => {
      schtasksResponses.push({ code: 0, stdout: "", stderr: "" }, NOT_REGISTERED, {
        code: 1,
        stdout: ZH_CN_DENIED_AS_UTF8,
        stderr: "",
      });
      powerShellTaskMocks.register.mockResolvedValue({
        ok: false,
        reason: "failed",
        detail: "拒绝访问。",
      });
      const { stdout, printed } = collectStdout();

      await expect(
        installScheduledTask({
          env,
          stdout,
          programArguments: ["node", "gateway.js", "--port", "18789"],
          environment: { KAIJIBOT_GATEWAY_PORT: "18789" },
        }),
      ).resolves.toBeDefined();

      const startupEntryPath = path.join(
        env.APPDATA,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
        "Startup",
        "KaijiBot Gateway.cmd",
      );
      await expect(fs.access(startupEntryPath)).resolves.toBeUndefined();
      expect(spawn).toHaveBeenCalledWith(
        "cmd.exe",
        ["/d", "/s", "/c", quoteCmdScriptArg(resolveTaskScriptPath(env))],
        expect.objectContaining({ detached: true, stdio: "ignore", windowsHide: true }),
      );
      expect(printed()).toContain("Scheduled Task registration failed");
      expect(printed()).toContain("PowerShell: 拒绝访问。");
      expect(printed()).toContain("schtasks: " + ZH_CN_DENIED_AS_UTF8);
      expect(printed()).toContain("Installed Windows login item");
    });
  });

  it("keeps the pre-fix behavior in legacy mode", async () => {
    await withWindowsEnv("kaijibot-win-legacy-", async ({ env }) => {
      process.env.KAIJIBOT_WINDOWS_SERVICE_LEGACY = "1";
      schtasksResponses.push(
        { code: 0, stdout: "", stderr: "" },
        NOT_REGISTERED,
        { code: 1, stdout: "", stderr: "ERROR: Access is denied." },
        // The watchdog task is created after the Startup fallback.
        { code: 0, stdout: "", stderr: "" },
        { code: 0, stdout: "", stderr: "" },
        NOT_REGISTERED,
        { code: 1, stdout: "", stderr: "ERROR: The task XML contains an unexpected node." },
      );
      const first = collectStdout();

      await installScheduledTask({
        env,
        stdout: first.stdout,
        programArguments: ["node", "gateway.js"],
        environment: {},
      });
      expect(first.printed()).toContain("Installed Windows login item");
      expect(first.printed()).not.toContain("Scheduled Task registration failed");
      expect(powerShellTaskMocks.register).not.toHaveBeenCalled();

      const second = collectStdout();
      await expect(
        installScheduledTask({
          env,
          stdout: second.stdout,
          programArguments: ["node", "gateway.js"],
          environment: {},
        }),
      ).rejects.toThrow("schtasks create failed");
    });
  });
});

describe("installWatchdogTask", () => {
  it("refreshes the scheduler defaults so the watchdog also runs on battery", async () => {
    await withWindowsEnv("kaijibot-win-watchdog-", async ({ env }) => {
      schtasksResponses.push({ code: 0, stdout: "", stderr: "" });
      const { stdout, printed } = collectStdout();

      await installWatchdogTask(env, stdout);

      expect(schtasksCalls).toEqual([
        expect.arrayContaining(["/Create", "/TN", "KaijiBot Gateway Watchdog", "/SC", "MINUTE"]),
      ]);
      // `schtasks /Create` keeps "do not start on batteries" (measured on Windows 11): an
      // unplugged laptop would lose its supervision.
      expect(powerShellTaskMocks.updateSettings).toHaveBeenCalledWith("KaijiBot Gateway Watchdog");
      expect(printed()).toContain("Installed Scheduled Task: KaijiBot Gateway Watchdog");
    });
  });

  it("keeps the pre-fix behavior in legacy mode", async () => {
    await withWindowsEnv("kaijibot-win-watchdog-legacy-", async ({ env }) => {
      process.env.KAIJIBOT_WINDOWS_SERVICE_LEGACY = "1";
      schtasksResponses.push({ code: 0, stdout: "", stderr: "" });
      const { stdout } = collectStdout();

      await installWatchdogTask(env, stdout);

      expect(powerShellTaskMocks.updateSettings).not.toHaveBeenCalled();
    });
  });
});

describe("startScheduledTaskVerified", () => {
  function verifiedDeps(params: { runCodes?: number[]; running?: Array<boolean | null> }) {
    const runCodes = [...(params.runCodes ?? [0])];
    const running = [...(params.running ?? [true])];
    let now = 0;
    return {
      deps: {
        run: vi.fn(async () => {
          const code = runCodes.length > 1 ? runCodes.shift() : runCodes[0];
          return {
            code: code ?? 0,
            stdout: "",
            stderr: code === 0 ? "" : "ERROR: Access is denied.",
          };
        }),
        readRunning: vi.fn(
          async (): Promise<boolean | null> =>
            running.length > 1 ? (running.shift() ?? null) : (running[0] ?? null),
        ),
        sleep: vi.fn(async (ms: number) => {
          now += ms;
        }),
        now: () => now,
      },
    };
  }

  it("accepts a run once the task reports Running", async () => {
    const { deps } = verifiedDeps({ running: [false, false, true] });

    await expect(startScheduledTaskVerified("KaijiBot Gateway", deps)).resolves.toEqual({
      started: true,
      detail: "",
    });
    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(deps.readRunning).toHaveBeenCalledTimes(3);
  });

  it("re-issues /Run while the exit code is 0 but the task never starts", async () => {
    // The scheduler accepts /Run (exit 0) yet leaves the task Ready, e.g. 0x800710E0.
    const { deps } = verifiedDeps({ runCodes: [0, 0, 0], running: [false] });

    const outcome = await startScheduledTaskVerified("KaijiBot Gateway", deps);

    expect(outcome.started).toBe(false);
    expect(deps.run).toHaveBeenCalledTimes(3);
  });

  it("starts on a later attempt after a refused run", async () => {
    const { deps } = verifiedDeps({ runCodes: [1, 0], running: [true] });

    await expect(startScheduledTaskVerified("KaijiBot Gateway", deps)).resolves.toEqual({
      started: true,
      detail: "",
    });
    expect(deps.run).toHaveBeenCalledTimes(2);
  });

  it("reports the schtasks error text when every run fails", async () => {
    const { deps } = verifiedDeps({ runCodes: [1], running: [false] });

    const outcome = await startScheduledTaskVerified("KaijiBot Gateway", deps);

    expect(outcome).toEqual({
      started: false,
      detail: "schtasks run failed: ERROR: Access is denied.",
    });
    expect(deps.readRunning).not.toHaveBeenCalled();
  });
});

describe("missing Scheduled Task detection", () => {
  // zh-CN: "错误: 系统找不到指定的文件。"
  const ZH_CN_MISSING = "错误: 系统找不到指定的文件。";

  it("recognizes the zh-CN missing-task message", () => {
    expect(
      classifyMissingScheduledTaskQuery({ detail: ZH_CN_MISSING, taskName: "KaijiBot Gateway" }),
    ).toBe(true);
  });

  it("lets the task listing decide when the wording is unknown", () => {
    const listed = ["KaijiBot Gateway Watchdog", "Other"];
    expect(
      classifyMissingScheduledTaskQuery({
        detail: "Ein unbekannter Fehler.",
        taskName: "KaijiBot Gateway",
        listedTaskNames: listed,
      }),
    ).toBe(true);
    expect(
      classifyMissingScheduledTaskQuery({
        detail: "Ein unbekannter Fehler.",
        taskName: "Other",
        listedTaskNames: listed,
      }),
    ).toBe(false);
  });

  it("does not call a task missing when it cannot be listed or access is denied", () => {
    expect(
      classifyMissingScheduledTaskQuery({
        detail: "错误: 拒绝访问。",
        taskName: "KaijiBot Gateway",
        listedTaskNames: [],
      }),
    ).toBe(false);
    expect(
      classifyMissingScheduledTaskQuery({
        detail: "Ein unbekannter Fehler.",
        taskName: "KaijiBot Gateway",
        listedTaskNames: null,
      }),
    ).toBe(false);
  });

  it("reads task names from a zh-CN CSV listing", () => {
    // Verbatim `schtasks /Query /FO CSV /NH` row (Windows 11, PowerShell 5.1), shortened.
    const csv = [
      '"KAIJILENOVO","\\KaijiBot Gateway","N/A","正在运行","只使用交互方式","2026/12/5 21:23:20","267009"',
      '"KAIJILENOVO","\\KaijiBot Gateway Watchdog","2026/12/5 21:30:00","就绪"',
      '"KAIJILENOVO","\\Folder\\Sub, ""quoted"" task","N/A","就绪"',
    ].join("\r\n");

    expect(parseSchtasksCsvTaskNames(csv)).toEqual([
      "KaijiBot Gateway",
      "KaijiBot Gateway Watchdog",
      'Folder\\Sub, "quoted" task',
    ]);
  });
});

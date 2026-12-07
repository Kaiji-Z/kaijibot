import fs from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// Before the fixtures: they load schtasks.ts, and the stand-ins must be registered by then.
import "./test-helpers/schtasks-base-mocks.js";
import { markGatewayStoppedByUser, readWatchdogHoldSync } from "../infra/watchdog-guard.js";
import type { LeftoverGatewayDeps } from "./schtasks.js";
import {
  inspectPortUsage,
  resetSchtasksBaseMocks,
  schtasksCalls,
  schtasksResponses,
  stopGatewayGracefully,
  withWindowsEnv,
  writeGatewayScript,
} from "./test-helpers/schtasks-fixtures.js";
import { publishedWatchdogScript } from "./test-helpers/watchdog-script-fixture.js";
import { WINDOWS_SERVICE_LEGACY_ENV } from "./windows-service-legacy.js";

const findVerifiedGatewayListenerPidsOnPortSync = vi.hoisted(() =>
  vi.fn<(port: number) => number[]>(() => []),
);
const findGatewayPidsByPortSync = vi.hoisted(() => vi.fn<(port: number) => number[]>(() => []));
const terminateWindowsProcessTree = vi.hoisted(() =>
  vi.fn<(pid: number) => Promise<void>>(() => Promise.resolve()),
);
vi.mock("../infra/gateway-processes.js", () => ({
  findVerifiedGatewayListenerPidsOnPortSync: (port: number) =>
    findVerifiedGatewayListenerPidsOnPortSync(port),
  // Nothing is left of a gateway unless a test lists one.
  findGatewayPidsByPortSync: (port: number) => findGatewayPidsByPortSync(port),
}));
// Ending what `/End` leaves behind would run taskkill for real.
vi.mock("../infra/windows-process-tree.js", () => ({
  terminateWindowsProcessTree: (pid: number) => terminateWindowsProcessTree(pid),
}));

const {
  buildWatchdogCmdScript,
  endGatewayByRequest,
  resolveWatchdogScriptsDir,
  restartScheduledTask,
  resolveTaskScriptPath,
  stopScheduledTask,
  waitScheduledTaskInstanceEnded,
} = await import("./schtasks.js");
// Not the default port: should the stand-in ever fail to apply, the real helper would be
// asked to stop whatever listens here.
const GATEWAY_PORT = 18999;
const TASK_NAME = "KaijiBot Gateway";
const OK = { code: 0, stdout: "", stderr: "" } as const;
const DENIED = { code: 1, stdout: "", stderr: "ERROR: Access is denied." } as const;
// `/Query /TN <task> /V /FO LIST` for a task whose instance has ended. Last Result is the only
// locale-independent field; 0 means the instance completed.
const TASK_NOT_RUNNING_QUERY = {
  code: 0,
  stdout: `TaskName: ${TASK_NAME}\r\nStatus: Ready\r\nLast Run Time: N/A\r\nLast Result: 0\r\n`,
  stderr: "",
} as const;
// 267009 (0x41301) is "task is currently running"; the verified start polls for it after /Run.
const TASK_RUNNING_QUERY = {
  code: 0,
  stdout: `TaskName: ${TASK_NAME}\r\nStatus: Running\r\nLast Run Time: N/A\r\nLast Result: 267009\r\n`,
  stderr: "",
} as const;
const FREE_PORT = { port: GATEWAY_PORT, status: "free" as const, listeners: [], hints: [] };

// A scheduler that answers from `reports`, then "unknown", on a clock that only moves when
// the code under test sleeps.
function fakeTaskEndDeps(reports: Array<boolean | null>) {
  let clock = 0;
  const readRunning = vi.fn(async () => reports.shift() ?? null);
  return {
    readRunning,
    deps: {
      readRunning,
      sleep: async (ms: number) => {
        clock += ms;
      },
      now: () => clock,
    },
  };
}

// What is left of a gateway of the port, listed by command line on a clock that only moves when
// the code under test sleeps.
function fakeLeftoverDeps(pids: () => number[]) {
  let clock = 0;
  const listGatewayPidsByPort = vi.fn((_port: number) => pids());
  const deps: LeftoverGatewayDeps = {
    listGatewayPidsByPort,
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
  return { listGatewayPidsByPort, deps };
}

// Makes ending a process take it off the listings, as it would on the machine.
function trackEnded(): Set<number> {
  const ended = new Set<number>();
  terminateWindowsProcessTree.mockImplementation(async (pid: number) => {
    ended.add(pid);
  });
  return ended;
}

function endedPids(): number[] {
  return terminateWindowsProcessTree.mock.calls.map(([pid]) => pid);
}

// vitest does not complain about a vi.mock path that resolves to nothing, so a typo in that
// path silently runs the real helper, which talks to whatever listens on the port. This file
// runs the Windows path, so fail here, before any test runs, unless the module really is the
// stand-in registered by test-helpers/schtasks-base-mocks.ts.
beforeAll(async () => {
  const helper = await import("../infra/gateway-graceful-stop-client.js");
  // The import hands back either the stand-in (one export) or the real module (it also
  // exports the request budget), depending on how this worker shares the module cache.
  // The caller must be present either way, nothing else may have joined it.
  expect(Object.keys(helper).filter((key) => key !== "GATEWAY_GRACEFUL_STOP_TIMEOUT_MS")).toEqual([
    "stopGatewayGracefully",
  ]);
});

async function withTask(
  run: (context: { env: Record<string, string>; stdout: PassThrough }) => Promise<void>,
) {
  await withWindowsEnv("kaijibot-win-graceful-", async ({ env }) => {
    await writeGatewayScript(env, GATEWAY_PORT);
    const stdout = new PassThrough();
    await run({ env, stdout });
  });
}

function schtasksOpCalls() {
  return schtasksCalls
    .filter((argv) => argv[0] === "/End" || argv[0] === "/Run")
    .map((argv) => argv[0]);
}

// `schtasks /End` ends the task's own cmd.exe and none of the node processes it started (measured
// 2026-12-06 on Windows 11), so whatever the gateway was doing goes on without it. The gateway is
// asked to drain and exit by itself first; /End stays as the stop for everything that request
// cannot reach.
describe("Scheduled Task stop/restart asks the gateway to exit by itself first", () => {
  let realPlatform: string;

  beforeAll(() => {
    realPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  });

  afterAll(() => {
    Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
  });

  beforeEach(() => {
    resetSchtasksBaseMocks();
    findVerifiedGatewayListenerPidsOnPortSync.mockReset();
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([]);
    inspectPortUsage.mockResolvedValue(FREE_PORT);
    // assertSchtasksAvailable (/Query) and isRegisteredScheduledTask (/Query /TN).
    schtasksResponses.push({ ...OK }, { ...OK });
  });

  afterEach(() => {
    delete process.env[WINDOWS_SERVICE_LEGACY_ENV];
  });

  it("stop: skips /End once the gateway has exited and the task is no longer running", async () => {
    await withTask(async ({ env, stdout }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY });

      await stopScheduledTask({ env, stdout });

      expect(stopGatewayGracefully).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ port: GATEWAY_PORT }),
      );
      expect(schtasksOpCalls()).toEqual([]);
    });
  });

  it.each(["unreachable", "timeout"] as const)(
    "stop: ends the task when the stop request ends in %s",
    async (outcome) => {
      await withTask(async ({ env, stdout }) => {
        stopGatewayGracefully.mockResolvedValue({ kind: outcome });
        schtasksResponses.push({ ...OK });

        await stopScheduledTask({ env, stdout });

        expect(stopGatewayGracefully).toHaveBeenCalledTimes(1);
        expect(schtasksOpCalls()).toEqual(["/End"]);
      });
    },
  );

  // The scheduler reports the instance ended some time after the gateway has left its port.
  // One later read is enough to see it, so /End is skipped.
  it("stop: skips /End when the task reports running first and ended on a later read", async () => {
    await withTask(async ({ env, stdout }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      schtasksResponses.push({ ...TASK_RUNNING_QUERY }, { ...TASK_NOT_RUNNING_QUERY });

      await stopScheduledTask({ env, stdout });

      expect(schtasksOpCalls()).toEqual([]);
    });
  });

  it("stop request: is true once the gateway stopped and its task reports the instance ended", async () => {
    await withTask(async ({ env }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      const { readRunning, deps } = fakeTaskEndDeps([true, false]);

      await expect(
        endGatewayByRequest({ env, port: GATEWAY_PORT, taskName: TASK_NAME }, deps),
      ).resolves.toBe(true);
      expect(readRunning).toHaveBeenCalledTimes(2);
    });
  });

  it("stop request: is false when the gateway stopped but its task keeps reporting running", async () => {
    await withTask(async ({ env }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      const { readRunning, deps } = fakeTaskEndDeps([true]);

      await expect(
        endGatewayByRequest({ env, port: GATEWAY_PORT, taskName: TASK_NAME }, deps),
      ).resolves.toBe(false);
      expect(readRunning).toHaveBeenCalledTimes(17);
    });
  });

  it.each(["unreachable", "timeout"] as const)(
    "stop request: does not ask the scheduler when the request ends in %s",
    async (outcome) => {
      await withTask(async ({ env }) => {
        stopGatewayGracefully.mockResolvedValue({ kind: outcome });
        const { readRunning, deps } = fakeTaskEndDeps([false]);

        await expect(
          endGatewayByRequest({ env, port: GATEWAY_PORT, taskName: TASK_NAME }, deps),
        ).resolves.toBe(false);
        expect(readRunning).not.toHaveBeenCalled();
      });
    },
  );

  it("restart: runs the task again without /End once the gateway has exited", async () => {
    await withTask(async ({ env, stdout }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY }, { ...OK }, { ...TASK_RUNNING_QUERY });

      await expect(restartScheduledTask({ env, stdout })).resolves.toEqual({
        outcome: "completed",
      });

      expect(schtasksOpCalls()).toEqual(["/Run"]);
      expect(schtasksCalls.at(-1)).toEqual(["/Query", "/TN", TASK_NAME, "/V", "/FO", "LIST"]);
      expect(schtasksCalls.at(-2)).toEqual(["/Run", "/TN", TASK_NAME]);
    });
  });

  it("restart: ends the task first when nothing answers the stop request", async () => {
    await withTask(async ({ env, stdout }) => {
      schtasksResponses.push({ ...OK }, { ...OK }, { ...TASK_RUNNING_QUERY });

      await expect(restartScheduledTask({ env, stdout })).resolves.toEqual({
        outcome: "completed",
      });

      expect(stopGatewayGracefully).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ port: GATEWAY_PORT }),
      );
      expect(schtasksOpCalls()).toEqual(["/End", "/Run"]);
    });
  });

  it("offers the task's own gateway token, and no auth when its script carries none", async () => {
    await withTask(async ({ env, stdout }) => {
      schtasksResponses.push({ ...OK });

      await stopScheduledTask({ env, stdout });

      expect(stopGatewayGracefully.mock.calls[0]?.[0]).not.toHaveProperty("auth");
    });

    await withWindowsEnv("kaijibot-win-graceful-", async ({ env }) => {
      await fs.mkdir(path.dirname(resolveTaskScriptPath(env)), { recursive: true });
      await fs.writeFile(
        resolveTaskScriptPath(env),
        [
          "@echo off",
          `set "KAIJIBOT_GATEWAY_PORT=${GATEWAY_PORT}"`,
          'set "KAIJIBOT_GATEWAY_TOKEN=task-token-123"',
          `"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\steipete\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\dist\\index.js" gateway --port ${GATEWAY_PORT}`,
          "",
        ].join("\r\n"),
        "utf8",
      );
      schtasksResponses.push({ ...OK }, { ...OK }, { ...OK });
      const stdout = new PassThrough();

      await stopScheduledTask({ env, stdout });

      // The last call: the first half of this test asked about the token-less script.
      expect(stopGatewayGracefully.mock.calls.at(-1)?.[0]).toMatchObject({
        port: GATEWAY_PORT,
        auth: { token: "task-token-123" },
      });
    });
  });

  it("legacy mode never asks the gateway and ends the task as before", async () => {
    process.env[WINDOWS_SERVICE_LEGACY_ENV] = "1";
    await withTask(async ({ env, stdout }) => {
      schtasksResponses.push({ ...OK });

      await stopScheduledTask({ env, stdout });

      expect(stopGatewayGracefully).not.toHaveBeenCalled();
      expect(schtasksOpCalls()).toEqual(["/End"]);
    });
  });
});

// The Windows watchdog is a Scheduled Task that starts the gateway whenever no gateway process
// exists. Measured 2026-12-06 on a zh-CN Windows 11: it undid `gateway stop` 30 s after
// "Stopped Scheduled Task", and a tick inside a restart ended in two instances.
describe("Scheduled Task stop/restart and the watchdog", () => {
  let realPlatform: string;

  beforeAll(() => {
    realPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  });

  afterAll(() => {
    Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
  });

  beforeEach(() => {
    resetSchtasksBaseMocks();
    findGatewayPidsByPortSync.mockReset();
    findGatewayPidsByPortSync.mockReturnValue([]);
    terminateWindowsProcessTree.mockReset();
    inspectPortUsage.mockResolvedValue(FREE_PORT);
    schtasksResponses.push({ ...OK }, { ...OK });
  });

  it("stop: tells the watchdog to leave the gateway down before the gateway is asked to stop", async () => {
    await withTask(async ({ env, stdout }) => {
      let holdWhenAsked: string | null = "not asked";
      stopGatewayGracefully.mockImplementation(async () => {
        holdWhenAsked = readWatchdogHoldSync(env)?.reason ?? null;
        return { kind: "stopped" };
      });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY });

      await stopScheduledTask({ env, stdout });

      expect(holdWhenAsked).toBe("stopped");
      expect(readWatchdogHoldSync(env)).toEqual({ reason: "stopped" });
      expect(schtasksOpCalls()).toEqual([]);
    });
  });

  // Measured 2026-12-07 on a zh-CN Windows 11: an update's service refresh was cut short, the
  // watchdog script of the previous version stayed, and it does not read the stopped marker:
  // the stop would have been undone as before the fix.
  it("stop: replaces a watchdog script of an older version before it tells the watchdog", async () => {
    await withTask(async ({ env, stdout }) => {
      const scriptsDir = resolveWatchdogScriptsDir(env);
      await fs.mkdir(scriptsDir, { recursive: true });
      const cmdPath = path.join(scriptsDir, "watchdog.cmd");
      await fs.writeFile(cmdPath, publishedWatchdogScript(env, TASK_NAME), "utf8");
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY });

      await stopScheduledTask({ env, stdout });

      expect(await fs.readFile(cmdPath, "utf8")).toBe(buildWatchdogCmdScript(env));
      expect(readWatchdogHoldSync(env)).toEqual({ reason: "stopped" });
    });
  });

  it("stop: the watchdog stays off after a stop that had nothing to stop", async () => {
    await withTask(async ({ env, stdout }) => {
      schtasksResponses.push({ ...OK });

      await stopScheduledTask({ env, stdout });

      expect(schtasksOpCalls()).toEqual(["/End"]);
      expect(readWatchdogHoldSync(env)).toEqual({ reason: "stopped" });
    });
  });

  it("stop: gives the watchdog its gateway back when the stop fails", async () => {
    await withTask(async ({ env, stdout }) => {
      schtasksResponses.push({ ...DENIED }, { ...TASK_RUNNING_QUERY });

      await expect(stopScheduledTask({ env, stdout })).rejects.toThrow(
        "schtasks end failed: ERROR: Access is denied.",
      );

      expect(readWatchdogHoldSync(env)).toBeNull();
    });
  });

  // A gateway that is still booting has no listener, so the listener cleanup never saw it; left
  // alone it came up beside the instance started next and took the port from it.
  it("stop: ends a gateway of the port that is still alive without listening", async () => {
    await withTask(async ({ env, stdout }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY });
      const ended = trackEnded();
      const leftover = fakeLeftoverDeps(() => (ended.has(4242) ? [] : [4242]));

      await stopScheduledTask({ env, stdout }, leftover.deps);

      expect(leftover.listGatewayPidsByPort).toHaveBeenCalledWith(GATEWAY_PORT);
      expect(terminateWindowsProcessTree).toHaveBeenCalledExactlyOnceWith(4242);
    });
  });

  // A gateway that is being started adds its second process a few seconds after the first.
  it("stop: ends the second process a starting gateway adds after the first was ended", async () => {
    await withTask(async ({ env, stdout }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY });
      const ended = trackEnded();
      const leftover = fakeLeftoverDeps(() => {
        if (!ended.has(4242)) {
          return [4242];
        }
        return ended.has(4243) ? [] : [4243];
      });

      await stopScheduledTask({ env, stdout }, leftover.deps);

      expect(endedPids()).toEqual([4242, 4243]);
    });
  });

  it("stop: lets a gateway that is only finishing its exit leave by itself", async () => {
    await withTask(async ({ env, stdout }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY });
      const listings = [[4242], [4242], []];
      const leftover = fakeLeftoverDeps(() => listings.shift() ?? []);

      await stopScheduledTask({ env, stdout }, leftover.deps);

      expect(leftover.listGatewayPidsByPort).toHaveBeenCalledTimes(3);
      expect(terminateWindowsProcessTree).not.toHaveBeenCalled();
    });
  });

  it("restart: holds the watchdog before the gateway is asked to stop, and lets go once the task runs again", async () => {
    await withTask(async ({ env, stdout }) => {
      let holdWhenAsked: string | null = "not asked";
      stopGatewayGracefully.mockImplementation(async () => {
        holdWhenAsked = readWatchdogHoldSync(env)?.reason ?? null;
        return { kind: "stopped" };
      });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY }, { ...OK }, { ...TASK_RUNNING_QUERY });

      await expect(restartScheduledTask({ env, stdout })).resolves.toEqual({
        outcome: "completed",
      });

      expect(holdWhenAsked).toBe("restart");
      expect(readWatchdogHoldSync(env)).toBeNull();
      expect(schtasksOpCalls()).toEqual(["/Run"]);
    });
  });

  // The update's service refresh installs the new watchdog script last and is killed after three
  // minutes. Measured 2026-12-07 on a zh-CN Windows 11: it did not get that far, the previous
  // version's script stayed, and not knowing the hold it started a second gateway in the gap.
  it("restart: replaces a watchdog script of an older version before it holds the watchdog", async () => {
    await withTask(async ({ env, stdout }) => {
      const scriptsDir = resolveWatchdogScriptsDir(env);
      await fs.mkdir(scriptsDir, { recursive: true });
      const cmdPath = path.join(scriptsDir, "watchdog.cmd");
      await fs.writeFile(cmdPath, publishedWatchdogScript(env, TASK_NAME), "utf8");
      let scriptWhenAsked: string | null = "not asked";
      stopGatewayGracefully.mockImplementation(async () => {
        scriptWhenAsked = await fs.readFile(cmdPath, "utf8");
        return { kind: "stopped" };
      });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY }, { ...OK }, { ...TASK_RUNNING_QUERY });

      await restartScheduledTask({ env, stdout });

      expect(scriptWhenAsked).toBe(buildWatchdogCmdScript(env));
      expect(readWatchdogHoldSync(env)).toBeNull();
      expect(schtasksOpCalls()).toEqual(["/Run"]);
    });
  });

  it("restart: leaves a watchdog script that serves another task alone and says so", async () => {
    await withTask(async ({ env, stdout }) => {
      const scriptsDir = resolveWatchdogScriptsDir(env);
      await fs.mkdir(scriptsDir, { recursive: true });
      const cmdPath = path.join(scriptsDir, "watchdog.cmd");
      const published = publishedWatchdogScript(env, "KaijiBot Other");
      await fs.writeFile(cmdPath, published, "utf8");
      let said = "";
      stdout.on("data", (chunk: Buffer | string) => {
        said += String(chunk);
      });
      schtasksResponses.push({ ...TASK_NOT_RUNNING_QUERY }, { ...OK }, { ...TASK_RUNNING_QUERY });

      await restartScheduledTask({ env, stdout });

      expect(await fs.readFile(cmdPath, "utf8")).toBe(published);
      expect(said).toContain(
        "Watchdog not held back: the installed watchdog script serves another",
      );
      expect(said).toContain("Restarted Scheduled Task");
    });
  });

  it("restart: ends what /End left of the gateway before the task is started again", async () => {
    await withTask(async ({ env, stdout }) => {
      schtasksResponses.push({ ...OK }, { ...OK }, { ...TASK_RUNNING_QUERY });
      const ended = trackEnded();
      let listedAtCall = -1;
      const leftover = fakeLeftoverDeps(() => {
        listedAtCall = schtasksCalls.length;
        return ended.has(4242) ? [] : [4242];
      });

      await restartScheduledTask({ env, stdout }, leftover.deps);

      expect(schtasksOpCalls()).toEqual(["/End", "/Run"]);
      expect(endedPids()).toEqual([4242]);
      const startedAtCall = schtasksCalls.findIndex((argv) => argv[0] === "/Run");
      expect(listedAtCall).toBeGreaterThanOrEqual(0);
      expect(listedAtCall).toBeLessThanOrEqual(startedAtCall);
    });
  });

  it("restart: lets the watchdog go when the gateway task cannot be started", async () => {
    await withTask(async ({ env, stdout }) => {
      schtasksResponses.push({ ...OK }, { ...DENIED }, { ...DENIED }, { ...DENIED });

      await expect(restartScheduledTask({ env, stdout })).rejects.toThrow(
        "schtasks run failed: ERROR: Access is denied.",
      );

      expect(readWatchdogHoldSync(env)).toBeNull();
    });
  });

  it("restart: takes a stop back", async () => {
    await withTask(async ({ env, stdout }) => {
      await markGatewayStoppedByUser(env);
      schtasksResponses.push({ ...OK }, { ...OK }, { ...TASK_RUNNING_QUERY });

      await restartScheduledTask({ env, stdout });

      expect(readWatchdogHoldSync(env)).toBeNull();
    });
  });
});

// The scheduler reports that the instance ended some time after the gateway has left its port.
describe("waitScheduledTaskInstanceEnded", () => {
  it("returns true as soon as the task reports its instance ended", async () => {
    const { readRunning, deps } = fakeTaskEndDeps([true, null, false]);

    await expect(waitScheduledTaskInstanceEnded(TASK_NAME, deps)).resolves.toBe(true);
    expect(readRunning).toHaveBeenCalledTimes(3);
  });

  it("gives the scheduler eight seconds, then returns false", async () => {
    const { readRunning, deps } = fakeTaskEndDeps([true]);

    await expect(waitScheduledTaskInstanceEnded(TASK_NAME, deps)).resolves.toBe(false);
    expect(readRunning).toHaveBeenCalledTimes(17);
    expect(deps.now()).toBe(8_000);
  });
});

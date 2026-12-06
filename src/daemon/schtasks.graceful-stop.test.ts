import fs from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// Before the fixtures: they load schtasks.ts, and the stand-ins must be registered by then.
import "./test-helpers/schtasks-base-mocks.js";
import {
  inspectPortUsage,
  resetSchtasksBaseMocks,
  schtasksCalls,
  schtasksResponses,
  stopGatewayGracefully,
  withWindowsEnv,
  writeGatewayScript,
} from "./test-helpers/schtasks-fixtures.js";
import { WINDOWS_SERVICE_LEGACY_ENV } from "./windows-service-legacy.js";

const findVerifiedGatewayListenerPidsOnPortSync = vi.hoisted(() =>
  vi.fn<(port: number) => number[]>(() => []),
);
vi.mock("../infra/gateway-processes.js", () => ({
  findVerifiedGatewayListenerPidsOnPortSync: (port: number) =>
    findVerifiedGatewayListenerPidsOnPortSync(port),
}));

const { restartScheduledTask, resolveTaskScriptPath, stopScheduledTask } =
  await import("./schtasks.js");
// Not the default port: should the stand-in ever fail to apply, the real helper would be
// asked to stop whatever listens here.
const GATEWAY_PORT = 18999;
const TASK_NAME = "KaijiBot Gateway";
const OK = { code: 0, stdout: "", stderr: "" } as const;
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

// `schtasks /End` kills the task's whole process tree, which cuts off whatever the gateway was
// doing. The gateway is now asked to drain and exit by itself first; /End stays as the stop
// for everything that request cannot reach.
describe("Scheduled Task stop/restart asks the gateway to exit by itself first", () => {
  let realPlatform: string;

  beforeAll(() => {
    realPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  });

  afterAll(() => {
    Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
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

  it("stop: ends the task when the gateway exited but the task still reports running", async () => {
    await withTask(async ({ env, stdout }) => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      schtasksResponses.push({ ...OK });

      await stopScheduledTask({ env, stdout });

      expect(schtasksOpCalls()).toEqual(["/End"]);
    });
  });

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
          `"C:\\Program Files\\nodejs\\node.exe" "C:\\kaijibot\\kaijibot.mjs" gateway --port ${GATEWAY_PORT}`,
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

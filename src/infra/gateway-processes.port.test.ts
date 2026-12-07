import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gatewayPortCommandLineRegexSource } from "./gateway-port-pattern.js";

const spawnSyncMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async () => {
  const { mockNodeBuiltinModule } = await import("../../test/helpers/node-builtin-mocks.js");
  return mockNodeBuiltinModule(
    () => vi.importActual<typeof import("node:child_process")>("node:child_process"),
    {
      spawnSync: (...args: unknown[]) => spawnSyncMock(...args),
    },
  );
});

const { findGatewayPidsByPortSync } = await import("./gateway-processes.js");

const realPlatform = process.platform;
const realPid = process.pid;

function onWindows<T>(run: () => T): T {
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  try {
    return run();
  } finally {
    Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
  }
}

beforeEach(() => {
  spawnSyncMock.mockReset();
  spawnSyncMock.mockReturnValue({ error: undefined, status: 0, stdout: "" });
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
  Object.defineProperty(process, "pid", { value: realPid, configurable: true });
});

describe("findGatewayPidsByPortSync", () => {
  it("lists the gateways of the port by their command line, the calling process left out", () => {
    spawnSyncMock.mockReturnValue({ error: undefined, status: 0, stdout: "50020\r\n60300\r\n" });
    Object.defineProperty(process, "pid", { value: 50020, configurable: true });

    expect(onWindows(() => findGatewayPidsByPortSync(18997))).toEqual([60300]);
  });

  it("asks PowerShell for the command lines of one port", () => {
    onWindows(() => findGatewayPidsByPortSync(18997));

    expect(spawnSyncMock).toHaveBeenCalledTimes(1);
    const [file, args, options] = spawnSyncMock.mock.calls[0] as [
      string,
      string[],
      { timeout?: number },
    ];
    expect(file).toBe("powershell");
    expect(args.slice(0, 2)).toEqual(["-NoProfile", "-Command"]);
    const command = args.slice(2).join(" ");
    expect(command).toContain(
      `$_.CommandLine -match '${gatewayPortCommandLineRegexSource(18997)}'`,
    );
    expect(command).toContain("-Filter \"Name='node.exe'\"");
    expect(options.timeout).toBe(5_000);
  });

  it("keeps the listing empty when PowerShell fails", () => {
    spawnSyncMock.mockReturnValue({ error: new Error("spawn failed"), status: null, stdout: "" });
    expect(onWindows(() => findGatewayPidsByPortSync(18997))).toEqual([]);
    spawnSyncMock.mockReturnValue({ error: undefined, status: 1, stdout: "50020" });
    expect(onWindows(() => findGatewayPidsByPortSync(18997))).toEqual([]);
  });

  it("ignores lines that are not a process id", () => {
    spawnSyncMock.mockReturnValue({
      error: undefined,
      status: 0,
      stdout: "\r\nabc\r\n0\r\n-4\r\n",
    });
    expect(onWindows(() => findGatewayPidsByPortSync(18997))).toEqual([]);
  });

  it("lists nothing for a port that is not one", () => {
    expect(onWindows(() => findGatewayPidsByPortSync(0))).toEqual([]);
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });

  it.skipIf(realPlatform === "win32")("lists nothing off Windows", () => {
    expect(findGatewayPidsByPortSync(18997)).toEqual([]);
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });
});

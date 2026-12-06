import { describe, expect, it, vi } from "vitest";
import {
  buildGatewayRelaunchArgv,
  launchDetachedWindowsProcess,
  parseWindowsProcessChainOutput,
  resolveGatewayTreeRoot,
  restartUnmanagedWindowsGateway,
  stopUnmanagedWindowsGateway,
  type UnmanagedWindowsDeps,
  type WindowsProcessChainEntry,
} from "./windows-unmanaged-restart.js";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return { ...actual, spawn: spawnMock };
});

// Shape measured on a real npm install: `kaijibot gateway run --port N` respawns once into a
// child whose argv drops `--port` (it takes the port from the environment).
const LISTENER: WindowsProcessChainEntry = {
  pid: 31968,
  parentPid: 31852,
  argv: [
    "D:\\Program Files\\nodejs\\node.exe",
    "--disable-warning=ExperimentalWarning",
    "C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\kaijibot.mjs",
    "gateway",
  ],
};
const WRAPPER: WindowsProcessChainEntry = {
  pid: 31852,
  parentPid: 32572,
  argv: [
    "D:\\Program Files\\nodejs\\node.exe",
    "C:\\Users\\kaiji\\AppData\\Roaming\\npm\\node_modules\\kaijibot\\kaijibot.mjs",
    "gateway",
    "run",
    "--port",
    "18899",
  ],
};
const SHELL: WindowsProcessChainEntry = {
  pid: 32572,
  parentPid: 1,
  argv: ["C:\\Program Files\\Git\\usr\\bin\\bash.exe"],
};

function fakeDeps(
  params: {
    chain?: WindowsProcessChainEntry[] | null;
    treeStops?: boolean;
    portFrees?: boolean;
    launchPid?: number | null;
    /** What the gateway.stop request comes back with; absent = the caller did not ask. */
    graceful?: "stopped" | "unreachable" | "timeout";
    /** The gateway says it stopped, but its processes are still there. */
    stopLeavesProcess?: boolean;
    /** The stop request gets to observe the launcher leaving after the gateway. */
    launcherLingers?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const alive = new Set<number>([31968, 31852]);
  const deps: UnmanagedWindowsDeps = {
    readProcessChain: () =>
      params.chain === undefined ? [LISTENER, WRAPPER, SHELL] : params.chain,
    terminateTree: async (pid) => {
      calls.push(`terminate:${pid}`);
      if (params.treeStops !== false) {
        alive.delete(31968);
        alive.delete(31852);
      }
    },
    isAlive: (pid) => alive.has(pid),
    waitForPortFree: async (port) => {
      calls.push(`port-free:${port}`);
      return params.portFrees !== false;
    },
    launchDetached: (argv) => {
      calls.push(`launch:${argv.join(" ")}`);
      return params.launchPid === undefined ? 4242 : params.launchPid;
    },
  };
  const graceful = params.graceful;
  if (graceful) {
    deps.requestGracefulStop = async ({ port, isProcessAlive }) => {
      calls.push(`graceful-stop:${port}`);
      if (graceful === "stopped" && !params.stopLeavesProcess) {
        if (params.launcherLingers) {
          // Seen on a real machine: the gateway exits first, the `kaijibot gateway` that
          // started it a moment later.
          calls.push(`launcher-still-alive:${isProcessAlive()}`);
          alive.delete(31968);
          calls.push(`launcher-alone:${isProcessAlive()}`);
          alive.delete(31852);
          calls.push(`tree-gone:${isProcessAlive()}`);
        } else {
          alive.delete(31968);
          alive.delete(31852);
        }
      }
      return { kind: graceful };
    };
  }
  return { deps, calls };
}

describe("unmanaged gateway process chain", () => {
  it("parses pid, parent pid and command line per line and skips unusable lines", () => {
    const chain = parseWindowsProcessChainOutput(
      [
        '31968\t31852\t"D:\\Program Files\\nodejs\\node.exe" --disable-warning=ExperimentalWarning C:\\x\\kaijibot.mjs gateway',
        "31852\t32572\t",
        "not-a-pid\t32572\tnode",
        "",
      ].join("\r\n"),
    );

    expect(chain).toEqual([
      {
        pid: 31968,
        parentPid: 31852,
        argv: [
          "D:\\Program Files\\nodejs\\node.exe",
          "--disable-warning=ExperimentalWarning",
          "C:\\x\\kaijibot.mjs",
          "gateway",
        ],
      },
      { pid: 31852, parentPid: 32572, argv: null },
    ]);
  });

  it("stops from the top-most kaijibot process, not from the listener", () => {
    expect(resolveGatewayTreeRoot([LISTENER, WRAPPER, SHELL])).toBe(WRAPPER);
  });

  it("stops at the listener when the parent is not a kaijibot gateway process", () => {
    expect(resolveGatewayTreeRoot([LISTENER, SHELL])).toBe(LISTENER);
    expect(resolveGatewayTreeRoot([])).toBeNull();
  });

  it("does not follow a broken chain (a recycled parent pid is not an ancestor)", () => {
    expect(resolveGatewayTreeRoot([LISTENER, { ...WRAPPER, pid: 40000 }, SHELL])).toBe(LISTENER);
  });

  it("relaunches the command the user started with the port made explicit", () => {
    expect(buildGatewayRelaunchArgv(WRAPPER, 18899)).toEqual(WRAPPER.argv);
    expect(
      buildGatewayRelaunchArgv({ ...LISTENER, argv: LISTENER.argv ?? [] }, 19000)?.slice(-2),
    ).toEqual(["--port", "19000"]);
    expect(
      buildGatewayRelaunchArgv(
        { pid: 1, parentPid: null, argv: ["node", "kaijibot.mjs", "gateway", "--port=1"] },
        19000,
      ),
    ).toEqual(["node", "kaijibot.mjs", "gateway", "--port=19000"]);
    expect(buildGatewayRelaunchArgv({ pid: 1, parentPid: null, argv: null }, 19000)).toBeNull();
  });
});

describe("restartUnmanagedWindowsGateway", () => {
  // Windows has no graceful signal: the gateway is asked to drain and exit by itself, and the
  // hard kill of the verified tree stays for everything that request cannot reach.
  it("lets the gateway drain and exit by itself when it answers the stop request", async () => {
    const { deps, calls } = fakeDeps({ graceful: "stopped" });

    const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(calls).toEqual([
      "graceful-stop:18899",
      "port-free:18899",
      `launch:${WRAPPER.argv?.join(" ")}`,
    ]);
    expect(outcome.outcome).toBe("restarted");
    if (outcome.outcome === "restarted") {
      expect(outcome.message).toContain("drained and stopped by itself");
    }
  });

  it.each(["unreachable", "timeout"] as const)(
    "falls back to terminating the tree when the stop request ends in %s",
    async (graceful) => {
      const { deps, calls } = fakeDeps({ graceful });

      const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

      expect(calls).toEqual([
        "graceful-stop:18899",
        "terminate:31852",
        "port-free:18899",
        `launch:${WRAPPER.argv?.join(" ")}`,
      ]);
      expect(outcome.outcome).toBe("restarted");
    },
  );

  it("lets the stop request wait for the launcher too, not only for the gateway", async () => {
    const { deps, calls } = fakeDeps({ graceful: "stopped", launcherLingers: true });

    const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(calls).toEqual([
      "graceful-stop:18899",
      "launcher-still-alive:true",
      "launcher-alone:true",
      "tree-gone:false",
      "port-free:18899",
      `launch:${WRAPPER.argv?.join(" ")}`,
    ]);
    expect(outcome.outcome).toBe("restarted");
    if (outcome.outcome === "restarted") {
      expect(outcome.message).toContain("drained and stopped by itself");
    }
  });

  it("still terminates the tree when the gateway says it stopped but its processes are alive", async () => {
    const { deps, calls } = fakeDeps({ graceful: "stopped", stopLeavesProcess: true });

    const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(calls).toEqual([
      "graceful-stop:18899",
      "terminate:31852",
      "port-free:18899",
      `launch:${WRAPPER.argv?.join(" ")}`,
    ]);
    expect(outcome.outcome).toBe("restarted");
  });

  it("stops the whole tree, waits for the port, then starts the replacement detached", async () => {
    const { deps, calls } = fakeDeps();

    const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(calls).toEqual([
      "terminate:31852",
      "port-free:18899",
      `launch:${WRAPPER.argv?.join(" ")}`,
    ]);
    expect(outcome.outcome).toBe("restarted");
    expect(outcome).toMatchObject({ newPid: 4242 });
    if (outcome.outcome === "restarted") {
      expect(outcome.message).toContain("no longer attached to the terminal");
    }
  });

  it("reports failure and launches nothing when the tree does not stop", async () => {
    const { deps, calls } = fakeDeps({ treeStops: false });

    const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(outcome.outcome).toBe("failed");
    expect(outcome.message).toContain("left running");
    expect(calls).toEqual(["terminate:31852"]);
  });

  it("does not start a second gateway while the port is still busy", async () => {
    const { deps, calls } = fakeDeps({ portFrees: false });

    const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(outcome.outcome).toBe("failed");
    expect(outcome.message).toContain("port is still busy");
    expect(calls.some((call) => call.startsWith("launch:"))).toBe(false);
  });

  it("gives the manual command when the replacement cannot be spawned", async () => {
    const { deps } = fakeDeps({ launchPid: null });

    const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(outcome.outcome).toBe("failed");
    expect(outcome.message).toContain("kaijibot gateway --port 18899");
  });

  it("falls back to the running CLI entry when the process chain cannot be read", async () => {
    const { deps, calls } = fakeDeps({ chain: null });

    const outcome = await restartUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(calls[0]).toBe("terminate:31968");
    expect(calls[2]).toMatch(/^launch:.*gateway --port 18899$/);
    expect(outcome.outcome).toBe("restarted");
  });
});

describe("stopUnmanagedWindowsGateway", () => {
  it("lets the gateway drain and exit by itself when it answers the stop request", async () => {
    const { deps, calls } = fakeDeps({ graceful: "stopped" });

    await expect(stopUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps)).resolves.toEqual({
      stopped: true,
      portFree: true,
      message:
        "Gateway on port 18899 drained and stopped by itself (pids 31968, 31852); no process was killed.",
    });
    expect(calls).toEqual(["graceful-stop:18899", "port-free:18899"]);
  });

  it.each(["unreachable", "timeout"] as const)(
    "falls back to terminating the tree when the stop request ends in %s",
    async (graceful) => {
      const { deps, calls } = fakeDeps({ graceful });

      await stopUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

      expect(calls).toEqual(["graceful-stop:18899", "terminate:31852", "port-free:18899"]);
    },
  );

  it("stops the whole tree and confirms the port is free", async () => {
    const { deps, calls } = fakeDeps();

    await expect(stopUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps)).resolves.toEqual({
      stopped: true,
      portFree: true,
      message: "Stopped unmanaged gateway process tree on port 18899: 31968, 31852.",
    });
    expect(calls).toEqual(["terminate:31852", "port-free:18899"]);
  });

  it("reports a tree that survives termination", async () => {
    const { deps } = fakeDeps({ treeStops: false });

    const outcome = await stopUnmanagedWindowsGateway({ pid: 31968, port: 18899 }, deps);

    expect(outcome.stopped).toBe(false);
    expect(outcome.message).toContain("Could not stop");
  });
});

describe("launchDetachedWindowsProcess", () => {
  it("starts detached and hidden without the Scheduled Task supervisor markers", () => {
    spawnMock.mockReset();
    spawnMock.mockReturnValue({ pid: 4242, unref: vi.fn(), on: vi.fn() });

    const pid = launchDetachedWindowsProcess(["node", "kaijibot.mjs", "gateway"], {
      PATH: "C:\\bin",
      KAIJIBOT_WINDOWS_TASK_NAME: "KaijiBot Gateway",
      KAIJIBOT_SERVICE_MARKER: "kaijibot",
      KAIJIBOT_SERVICE_KIND: "gateway",
    });

    expect(pid).toBe(4242);
    expect(spawnMock).toHaveBeenCalledWith(
      "node",
      ["kaijibot.mjs", "gateway"],
      expect.objectContaining({ detached: true, stdio: "ignore", windowsHide: true }),
    );
    const options = spawnMock.mock.calls[0]?.[2] as { env: Record<string, string> };
    expect(options.env).toEqual({ PATH: "C:\\bin" });
  });
});

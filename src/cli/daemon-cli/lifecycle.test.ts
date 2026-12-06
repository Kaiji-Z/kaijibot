import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { captureEnv } from "../../test-utils/env.js";

type RestartHealthSnapshot = {
  healthy: boolean;
  staleGatewayPids: number[];
  runtime: { status?: string };
  portUsage: { port: number; status: string; listeners: []; hints: []; errors?: string[] };
  waitOutcome?: string;
  elapsedMs?: number;
};

type RestartPostCheckContext = {
  json: boolean;
  stdout: NodeJS.WritableStream;
  warnings: string[];
  fail: (message: string, hints?: string[]) => void;
};

type RestartParams = {
  opts?: { json?: boolean };
  postRestartCheck?: (ctx: RestartPostCheckContext) => Promise<void>;
};

const service = {
  readCommand: vi.fn(),
  restart: vi.fn(),
};

const runServiceStart = vi.fn();
const runServiceRestart = vi.fn();
const runServiceStop = vi.fn();
const waitForGatewayHealthyListener = vi.fn();
const waitForGatewayHealthyRestart = vi.fn();
const terminateStaleGatewayPids = vi.fn();
const renderGatewayPortHealthDiagnostics = vi.fn(() => ["diag: unhealthy port"]);
const renderRestartDiagnostics = vi.fn(() => ["diag: unhealthy runtime"]);
const resolveGatewayPort = vi.hoisted(() => vi.fn((_cfg?: unknown, _env?: unknown) => 18789));
const findVerifiedGatewayListenerPidsOnPortSync = vi.fn<(port: number) => number[]>(() => []);
const signalVerifiedGatewayPidSync = vi.fn<(pid: number, signal: "SIGTERM" | "SIGUSR1") => void>();
const formatGatewayPidList = vi.fn<(pids: number[]) => string>((pids) => pids.join(", "));
const probeGateway = vi.fn<
  (opts: {
    url: string;
    auth?: { token?: string; password?: string };
    timeoutMs: number;
  }) => Promise<{
    ok: boolean;
    configSnapshot: unknown;
  }>
>();
const isRestartEnabled = vi.fn<(config?: { commands?: unknown }) => boolean>(() => true);
const loadConfig = vi.hoisted(() => vi.fn(() => ({})));
const recoverInstalledLaunchAgent = vi.hoisted(() => vi.fn());

vi.mock("../../config/config.js", () => ({
  loadConfig: () => loadConfig(),
  readBestEffortConfig: async () => loadConfig(),
  resolveGatewayPort: (cfg?: unknown, env?: unknown) => resolveGatewayPort(cfg, env),
}));

vi.mock("../../infra/gateway-processes.js", () => ({
  findVerifiedGatewayListenerPidsOnPortSync: (port: number) =>
    findVerifiedGatewayListenerPidsOnPortSync(port),
  signalVerifiedGatewayPidSync: (pid: number, signal: "SIGTERM" | "SIGUSR1") =>
    signalVerifiedGatewayPidSync(pid, signal),
  formatGatewayPidList: (pids: number[]) => formatGatewayPidList(pids),
}));

vi.mock("../../gateway/probe.js", () => ({
  probeGateway: (opts: {
    url: string;
    auth?: { token?: string; password?: string };
    timeoutMs: number;
  }) => probeGateway(opts),
}));

vi.mock("../../config/commands.js", () => ({
  isRestartEnabled: (config?: { commands?: unknown }) => isRestartEnabled(config),
}));

const tryResolveGatewayService = vi.hoisted(() =>
  vi.fn<() => typeof service | null>(() => service),
);

vi.mock("../../daemon/service.js", () => ({
  tryResolveGatewayService: () => tryResolveGatewayService(),
}));

vi.mock("./launchd-recovery.js", () => ({
  recoverInstalledLaunchAgent: (args: { result: "started" | "restarted" }) =>
    recoverInstalledLaunchAgent(args),
}));

vi.mock("./restart-health.js", () => ({
  DEFAULT_RESTART_HEALTH_ATTEMPTS: 120,
  DEFAULT_RESTART_HEALTH_DELAY_MS: 500,
  waitForGatewayHealthyListener,
  waitForGatewayHealthyRestart,
  renderGatewayPortHealthDiagnostics,
  terminateStaleGatewayPids,
  renderRestartDiagnostics,
}));

vi.mock("./lifecycle-core.js", () => ({
  runServiceRestart,
  runServiceStart,
  runServiceStop,
  runServiceUninstall: vi.fn(),
}));

const unmanagedWindows = vi.hoisted(() => ({
  restart: vi.fn(),
  stop: vi.fn(),
  alivePids: new Set<number>(),
}));
const stopGatewayGracefully = vi.hoisted(() => vi.fn());

vi.mock("../../infra/gateway-graceful-stop-client.js", () => ({
  stopGatewayGracefully: (params: unknown) => stopGatewayGracefully(params),
}));

vi.mock("./windows-unmanaged-restart.js", () => ({
  restartUnmanagedWindowsGateway: (...args: unknown[]) => unmanagedWindows.restart(...args),
  stopUnmanagedWindowsGateway: (...args: unknown[]) => unmanagedWindows.stop(...args),
  isPidAlive: (pid: number) => unmanagedWindows.alivePids.has(pid),
}));

// The Windows branch of runDaemonRestart writes a handoff file into the state dir; never
// let a test touch the real one.
vi.mock("../../infra/restart-handoff.js", () => ({
  writeGatewayRestartHandoffSync: vi.fn(),
}));

// vitest does not complain about a vi.mock path that resolves to nothing, so a typo in that
// path silently runs the real stop helper, which talks to whatever listens on the port. Fail
// here, before any test runs, unless the module really is the mock above.
beforeAll(async () => {
  const helper = await import("../../infra/gateway-graceful-stop-client.js");
  expect(Object.keys(helper)).toEqual(["stopGatewayGracefully"]);
});

describe("runDaemonRestart health checks", () => {
  let runDaemonStart: (opts?: { json?: boolean }) => Promise<boolean>;
  let runDaemonRestart: (opts?: { json?: boolean }) => Promise<boolean>;
  let runDaemonStop: (opts?: { json?: boolean }) => Promise<boolean>;
  let envSnapshot: ReturnType<typeof captureEnv>;

  function mockUnmanagedRestart({
    runPostRestartCheck = false,
  }: {
    runPostRestartCheck?: boolean;
  } = {}) {
    runServiceRestart.mockImplementation(
      async (params: RestartParams & { onNotLoaded?: () => Promise<unknown> }) => {
        await params.onNotLoaded?.();
        if (runPostRestartCheck) {
          await params.postRestartCheck?.({
            json: Boolean(params.opts?.json),
            stdout: process.stdout,
            warnings: [],
            fail: (message: string) => {
              throw new Error(message);
            },
          });
        }
        return true;
      },
    );
  }

  beforeAll(async () => {
    ({ runDaemonStart, runDaemonRestart, runDaemonStop } = await import("./lifecycle.js"));
  });

  beforeEach(() => {
    envSnapshot = captureEnv(["KAIJIBOT_CONTAINER_HINT", "KAIJIBOT_PROFILE"]);
    delete process.env.KAIJIBOT_CONTAINER_HINT;
    service.readCommand.mockReset();
    service.restart.mockReset();
    runServiceStart.mockReset();
    runServiceRestart.mockReset();
    runServiceStop.mockReset();
    waitForGatewayHealthyListener.mockReset();
    waitForGatewayHealthyRestart.mockReset();
    terminateStaleGatewayPids.mockReset();
    renderGatewayPortHealthDiagnostics.mockReset();
    renderRestartDiagnostics.mockReset();
    resolveGatewayPort.mockReset();
    findVerifiedGatewayListenerPidsOnPortSync.mockReset();
    signalVerifiedGatewayPidSync.mockReset();
    formatGatewayPidList.mockReset();
    probeGateway.mockReset();
    isRestartEnabled.mockReset();
    loadConfig.mockReset();
    recoverInstalledLaunchAgent.mockReset();
    tryResolveGatewayService.mockReset();
    unmanagedWindows.restart.mockReset();
    unmanagedWindows.stop.mockReset();
    unmanagedWindows.alivePids.clear();
    stopGatewayGracefully.mockReset();
    stopGatewayGracefully.mockResolvedValue({ kind: "unreachable" });

    service.readCommand.mockResolvedValue({
      programArguments: ["kaijibot", "gateway", "--port", "18789"],
      environment: {},
    });
    service.restart.mockResolvedValue({ outcome: "completed" });
    runServiceStart.mockResolvedValue(undefined);
    recoverInstalledLaunchAgent.mockResolvedValue(null);
    tryResolveGatewayService.mockReturnValue(service);

    runServiceRestart.mockImplementation(async (params: RestartParams) => {
      const fail = (message: string, hints?: string[]) => {
        const err = new Error(message) as Error & { hints?: string[] };
        err.hints = hints;
        throw err;
      };
      await params.postRestartCheck?.({
        json: Boolean(params.opts?.json),
        stdout: process.stdout,
        warnings: [],
        fail,
      });
      return true;
    });
    runServiceStop.mockResolvedValue(undefined);
    waitForGatewayHealthyListener.mockResolvedValue({
      healthy: true,
      portUsage: { port: 18789, status: "busy", listeners: [], hints: [] },
    });
    waitForGatewayHealthyRestart.mockResolvedValue({
      healthy: true,
      staleGatewayPids: [],
      runtime: { status: "running" },
      portUsage: { port: 18789, status: "busy", listeners: [], hints: [] },
    });
    probeGateway.mockResolvedValue({
      ok: true,
      configSnapshot: { commands: { restart: true } },
    });
    isRestartEnabled.mockReturnValue(true);
    signalVerifiedGatewayPidSync.mockImplementation(() => {});
    formatGatewayPidList.mockImplementation((pids) => pids.join(", "));
  });

  afterEach(() => {
    envSnapshot.restore();
    vi.restoreAllMocks();
  });

  it("re-bootstraps an installed LaunchAgent when start finds it not loaded", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    recoverInstalledLaunchAgent.mockResolvedValue({
      result: "started",
      loaded: true,
      message: "Gateway LaunchAgent was installed but not loaded; re-bootstrapped launchd service.",
    });
    runServiceStart.mockImplementation(async (params: { onNotLoaded?: () => Promise<unknown> }) => {
      await params.onNotLoaded?.();
    });

    await runDaemonStart({ json: true });

    expect(recoverInstalledLaunchAgent).toHaveBeenCalledWith({ result: "started" });
  });

  it("kills stale gateway pids and retries restart", async () => {
    const unhealthy: RestartHealthSnapshot = {
      healthy: false,
      staleGatewayPids: [1993],
      runtime: { status: "stopped" },
      portUsage: { port: 18789, status: "busy", listeners: [], hints: [] },
    };
    const healthy: RestartHealthSnapshot = {
      healthy: true,
      staleGatewayPids: [],
      runtime: { status: "running" },
      portUsage: { port: 18789, status: "busy", listeners: [], hints: [] },
    };
    waitForGatewayHealthyRestart.mockResolvedValueOnce(unhealthy).mockResolvedValueOnce(healthy);
    terminateStaleGatewayPids.mockResolvedValue([1993]);

    const result = await runDaemonRestart({ json: true });

    expect(result).toBe(true);
    expect(terminateStaleGatewayPids).toHaveBeenCalledWith([1993]);
    expect(service.restart).toHaveBeenCalledTimes(1);
    expect(waitForGatewayHealthyRestart).toHaveBeenCalledTimes(2);
  });

  it("skips stale-pid retry health checks when the retry restart is only scheduled", async () => {
    const unhealthy: RestartHealthSnapshot = {
      healthy: false,
      staleGatewayPids: [1993],
      runtime: { status: "stopped" },
      portUsage: { port: 18789, status: "busy", listeners: [], hints: [] },
    };
    waitForGatewayHealthyRestart.mockResolvedValueOnce(unhealthy);
    terminateStaleGatewayPids.mockResolvedValue([1993]);
    service.restart.mockResolvedValueOnce({ outcome: "scheduled" });

    const result = await runDaemonRestart({ json: true });

    expect(result).toBe(true);
    expect(terminateStaleGatewayPids).toHaveBeenCalledWith([1993]);
    expect(service.restart).toHaveBeenCalledTimes(1);
    expect(waitForGatewayHealthyRestart).toHaveBeenCalledTimes(1);
  });

  it("fails restart when gateway remains unhealthy after the full timeout", async () => {
    const { formatCliCommand } = await import("../command-format.js");
    const unhealthy: RestartHealthSnapshot = {
      healthy: false,
      staleGatewayPids: [],
      runtime: { status: "stopped" },
      portUsage: { port: 18789, status: "free", listeners: [], hints: [] },
      waitOutcome: "timeout",
      elapsedMs: 60_000,
    };
    waitForGatewayHealthyRestart.mockResolvedValue(unhealthy);

    await expect(runDaemonRestart({ json: true })).rejects.toMatchObject({
      message: "Gateway restart timed out after 60s waiting for health checks.",
      hints: [
        formatCliCommand("kaijibot gateway status --deep"),
        formatCliCommand("kaijibot doctor"),
      ],
    });
    expect(terminateStaleGatewayPids).not.toHaveBeenCalled();
    expect(renderRestartDiagnostics).toHaveBeenCalledTimes(1);
  });

  it("fails restart with a stopped-free message when the waiter exits early", async () => {
    const { formatCliCommand } = await import("../command-format.js");
    const unhealthy: RestartHealthSnapshot = {
      healthy: false,
      staleGatewayPids: [],
      runtime: { status: "stopped" },
      portUsage: { port: 18789, status: "free", listeners: [], hints: [] },
      waitOutcome: "stopped-free",
      elapsedMs: 12_500,
    };
    waitForGatewayHealthyRestart.mockResolvedValue(unhealthy);

    await expect(runDaemonRestart({ json: true })).rejects.toMatchObject({
      message:
        "Gateway restart failed after 13s: service stayed stopped and health checks never came up.",
      hints: [
        formatCliCommand("kaijibot gateway status --deep"),
        formatCliCommand("kaijibot doctor"),
      ],
    });
    expect(terminateStaleGatewayPids).not.toHaveBeenCalled();
    expect(renderRestartDiagnostics).toHaveBeenCalledTimes(1);
  });

  it("signals an unmanaged gateway process on stop", async () => {
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200, 4200, 4300]);
    runServiceStop.mockImplementation(async (params: { onNotLoaded?: () => Promise<unknown> }) => {
      await params.onNotLoaded?.();
    });

    await runDaemonStop({ json: true });

    expect(findVerifiedGatewayListenerPidsOnPortSync).toHaveBeenCalledWith(18789);
    expect(signalVerifiedGatewayPidSync).toHaveBeenCalledWith(4200, "SIGTERM");
    expect(signalVerifiedGatewayPidSync).toHaveBeenCalledWith(4300, "SIGTERM");
  });

  it("signals a single unmanaged gateway process on restart", async () => {
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200]);
    mockUnmanagedRestart({ runPostRestartCheck: true });

    await runDaemonRestart({ json: true });

    expect(findVerifiedGatewayListenerPidsOnPortSync).toHaveBeenCalledWith(18789);
    expect(signalVerifiedGatewayPidSync).toHaveBeenCalledWith(4200, "SIGUSR1");
    expect(probeGateway).toHaveBeenCalledTimes(1);
    expect(waitForGatewayHealthyListener).toHaveBeenCalledTimes(1);
    expect(waitForGatewayHealthyRestart).not.toHaveBeenCalled();
    expect(terminateStaleGatewayPids).not.toHaveBeenCalled();
    expect(service.restart).not.toHaveBeenCalled();
  });

  it("prefers unmanaged restart over launchd repair when a gateway listener is present", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200]);
    mockUnmanagedRestart({ runPostRestartCheck: true });

    await runDaemonRestart({ json: true });

    expect(signalVerifiedGatewayPidSync).toHaveBeenCalledWith(4200, "SIGUSR1");
    expect(recoverInstalledLaunchAgent).not.toHaveBeenCalled();
    expect(waitForGatewayHealthyListener).toHaveBeenCalledTimes(1);
    expect(waitForGatewayHealthyRestart).not.toHaveBeenCalled();
  });

  it("re-bootstraps an installed LaunchAgent on restart when no unmanaged listener exists", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    recoverInstalledLaunchAgent.mockResolvedValue({
      result: "restarted",
      loaded: true,
      message: "Gateway LaunchAgent was installed but not loaded; re-bootstrapped launchd service.",
    });
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([]);
    runServiceRestart.mockImplementation(
      async (params: RestartParams & { onNotLoaded?: () => Promise<unknown> }) => {
        await params.onNotLoaded?.();
        await params.postRestartCheck?.({
          json: Boolean(params.opts?.json),
          stdout: process.stdout,
          warnings: [],
          fail: (message: string) => {
            throw new Error(message);
          },
        });
        return true;
      },
    );

    await runDaemonRestart({ json: true });

    expect(recoverInstalledLaunchAgent).toHaveBeenCalledWith({ result: "restarted" });
    expect(signalVerifiedGatewayPidSync).not.toHaveBeenCalled();
    expect(waitForGatewayHealthyListener).not.toHaveBeenCalled();
    expect(waitForGatewayHealthyRestart).toHaveBeenCalledTimes(1);
    expect(service.restart).not.toHaveBeenCalled();
  });

  it("fails unmanaged restart when multiple gateway listeners are present", async () => {
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200, 4300]);
    mockUnmanagedRestart();

    await expect(runDaemonRestart({ json: true })).rejects.toThrow(
      "multiple gateway processes are listening on port 18789",
    );
  });

  it("fails unmanaged restart when the running gateway has commands.restart disabled", async () => {
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200]);
    probeGateway.mockResolvedValue({
      ok: true,
      configSnapshot: { commands: { restart: false } },
    });
    isRestartEnabled.mockReturnValue(false);
    mockUnmanagedRestart();

    await expect(runDaemonRestart({ json: true })).rejects.toThrow(
      "Gateway restart is disabled in the running gateway config",
    );
  });

  it("skips unmanaged signaling for pids that are not live gateway processes", async () => {
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([]);
    runServiceStop.mockImplementation(async (params: { onNotLoaded?: () => Promise<unknown> }) => {
      await params.onNotLoaded?.();
    });

    await runDaemonStop({ json: true });

    expect(signalVerifiedGatewayPidSync).not.toHaveBeenCalled();
  });

  it("restart sends SIGUSR1 directly on unsupported platforms (Android/Termux)", async () => {
    tryResolveGatewayService.mockReturnValue(null);
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([7777]);
    waitForGatewayHealthyListener.mockResolvedValue({ healthy: true });

    const result = await runDaemonRestart();

    expect(signalVerifiedGatewayPidSync).toHaveBeenCalledWith(7777, "SIGUSR1");
    expect(waitForGatewayHealthyListener).toHaveBeenCalledWith(
      expect.objectContaining({ port: 18789 }),
    );
    expect(result).toBe(true);
  });

  it("restart returns false on unsupported platforms when no gateway process exists", async () => {
    tryResolveGatewayService.mockReturnValue(null);
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([]);

    const result = await runDaemonRestart();

    expect(signalVerifiedGatewayPidSync).not.toHaveBeenCalled();
    expect(result).toBe(false);
  });

  it("restart returns false on unsupported platforms when health check times out", async () => {
    tryResolveGatewayService.mockReturnValue(null);
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([7777]);
    waitForGatewayHealthyListener.mockResolvedValue({ healthy: false });

    const result = await runDaemonRestart();

    expect(signalVerifiedGatewayPidSync).toHaveBeenCalledWith(7777, "SIGUSR1");
    expect(result).toBe(false);
  });

  it("stop sends SIGTERM directly on unsupported platforms (Android/Termux)", async () => {
    tryResolveGatewayService.mockReturnValue(null);
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([7777]);

    await runDaemonStop();

    expect(signalVerifiedGatewayPidSync).toHaveBeenCalledWith(7777, "SIGTERM");
  });

  it("stop returns false on unsupported platforms when no gateway process exists", async () => {
    tryResolveGatewayService.mockReturnValue(null);
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([]);

    const result = await runDaemonStop();

    expect(signalVerifiedGatewayPidSync).not.toHaveBeenCalled();
    expect(result).toBe(false);
  });

  it("start returns false and hints at foreground start on unsupported platforms", async () => {
    tryResolveGatewayService.mockReturnValue(null);

    const result = await runDaemonStart();

    expect(result).toBe(false);
  });

  // Node on Windows throws ERR_UNKNOWN_SIGNAL for SIGUSR1, so an unmanaged gateway there
  // (no Scheduled Task) could never be restarted; it kept running the old code after update.
  async function onWindows<T>(run: () => Promise<T>): Promise<T> {
    const realPlatform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    try {
      return await run();
    } finally {
      Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
    }
  }

  it("restarts an unmanaged gateway on Windows by replacing the process tree, not with SIGUSR1", async () => {
    tryResolveGatewayService.mockReturnValue(null);
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200]);
    unmanagedWindows.restart.mockResolvedValue({
      outcome: "restarted",
      message: "tree restarted",
      newPid: 5300,
    });

    await expect(onWindows(() => runDaemonRestart({ json: true }))).resolves.toBe(true);

    expect(signalVerifiedGatewayPidSync).not.toHaveBeenCalled();
    // The stop request is a dependency of the tree functions (their second argument).
    expect(unmanagedWindows.restart).toHaveBeenCalledWith(
      { pid: 4200, port: 18789 },
      expect.objectContaining({ requestGracefulStop: expect.any(Function) }),
    );
    // A hard kill cuts off in-flight turns; the gateway gets the chance to drain and exit first.
    const restartDeps = unmanagedWindows.restart.mock.calls[0]?.[1] as {
      requestGracefulStop: (params: {
        port: number;
        isProcessAlive: () => boolean;
      }) => Promise<unknown>;
    };
    const isTreeAlive = () => true;
    stopGatewayGracefully.mockResolvedValue({ kind: "unreachable" });
    await restartDeps.requestGracefulStop({ port: 18789, isProcessAlive: isTreeAlive });
    // The request must not report success while any of the processes is still there.
    expect(stopGatewayGracefully).toHaveBeenCalledExactlyOnceWith({
      port: 18789,
      reason: "gateway restart",
      isProcessAlive: isTreeAlive,
    });
    expect(waitForGatewayHealthyListener).toHaveBeenCalledTimes(1);
  });

  it("fails an unmanaged Windows restart when the process tree cannot be replaced", async () => {
    tryResolveGatewayService.mockReturnValue(null);
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200]);
    unmanagedWindows.restart.mockResolvedValue({
      outcome: "failed",
      message: "Could not stop the unmanaged gateway process tree on port 18789",
    });

    await expect(onWindows(() => runDaemonRestart({ json: true }))).rejects.toThrow(
      "Could not stop the unmanaged gateway process tree",
    );

    expect(signalVerifiedGatewayPidSync).not.toHaveBeenCalled();
    expect(waitForGatewayHealthyListener).not.toHaveBeenCalled();
  });

  it("stops an unmanaged gateway on Windows by terminating the process tree, not with SIGTERM", async () => {
    tryResolveGatewayService.mockReturnValue(null);
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200]);
    unmanagedWindows.stop.mockResolvedValue({
      stopped: true,
      portFree: true,
      message: "tree stopped",
    });

    await expect(onWindows(() => runDaemonStop({ json: true }))).resolves.toBe(true);

    expect(signalVerifiedGatewayPidSync).not.toHaveBeenCalled();
    expect(unmanagedWindows.stop).toHaveBeenCalledWith(
      { pid: 4200, port: 18789 },
      expect.objectContaining({ requestGracefulStop: expect.any(Function) }),
    );
    const stopDeps = unmanagedWindows.stop.mock.calls[0]?.[1] as {
      requestGracefulStop: (params: {
        port: number;
        isProcessAlive: () => boolean;
      }) => Promise<unknown>;
    };
    const isTreeAlive = () => false;
    stopGatewayGracefully.mockResolvedValue({ kind: "unreachable" });
    await stopDeps.requestGracefulStop({ port: 18789, isProcessAlive: isTreeAlive });
    expect(stopGatewayGracefully).toHaveBeenCalledExactlyOnceWith({
      port: 18789,
      reason: "gateway stop",
      isProcessAlive: isTreeAlive,
    });
  });

  it("keeps the signal path on Windows when the legacy switch is set", async () => {
    process.env.KAIJIBOT_WINDOWS_SERVICE_LEGACY = "1";
    try {
      tryResolveGatewayService.mockReturnValue(null);
      findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200]);

      await expect(onWindows(() => runDaemonRestart({ json: true }))).resolves.toBe(true);

      expect(signalVerifiedGatewayPidSync).toHaveBeenCalledWith(4200, "SIGUSR1");
      expect(unmanagedWindows.restart).not.toHaveBeenCalled();
    } finally {
      delete process.env.KAIJIBOT_WINDOWS_SERVICE_LEGACY;
    }
  });

  it("does not fail the restart when the Windows replacement is still booting", async () => {
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4200]);
    unmanagedWindows.restart.mockResolvedValue({
      outcome: "restarted",
      message: "tree restarted",
      newPid: 5300,
    });
    unmanagedWindows.alivePids.add(5300);
    waitForGatewayHealthyListener.mockResolvedValue({ healthy: false });
    runServiceRestart.mockImplementation(
      async (params: RestartParams & { onNotLoaded?: () => Promise<unknown> }) => {
        await params.onNotLoaded?.();
        await params.postRestartCheck?.({
          json: Boolean(params.opts?.json),
          stdout: process.stdout,
          warnings: [],
          fail: (message: string) => {
            throw new Error(message);
          },
        });
        return true;
      },
    );

    try {
      // A dead replacement still fails the restart.
      unmanagedWindows.alivePids.clear();
      await expect(onWindows(() => runDaemonRestart({ json: true }))).rejects.toThrow(/timed out/);

      // A live one is reported as still starting, not as a failed restart.
      unmanagedWindows.alivePids.add(5300);
      await expect(onWindows(() => runDaemonRestart({ json: true }))).resolves.toBe(true);
    } finally {
      unmanagedWindows.alivePids.clear();
    }
  });
});

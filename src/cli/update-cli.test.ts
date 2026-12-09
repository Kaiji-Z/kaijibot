import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Command } from "commander";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_BUNDLED_RUNTIME_SIDECAR_PATHS } from "../../test/helpers/bundled-runtime-sidecars.js";
import type { KaijiBotConfig, ConfigFileSnapshot } from "../config/types.kaijibot.js";
import type { UpdateRunResult } from "../infra/update-runner.js";
import { withEnvAsync } from "../test-utils/env.js";
import { createCliRuntimeCapture } from "./test-runtime-capture.js";
import { isOwningNpmCommand } from "./update-cli.test-helpers.js";

const confirm = vi.fn();
const select = vi.fn();
const spinner = vi.fn(() => ({ start: vi.fn(), stop: vi.fn() }));
const isCancel = (value: unknown) => value === "cancel";

const readPackageName = vi.fn();
const readPackageVersion = vi.fn();
const resolveGlobalManager = vi.fn();
const serviceLoaded = vi.fn();
const prepareRestartScript = vi.fn();
const runRestartScript = vi.fn();
const mockedRunDaemonInstall = vi.fn();
const serviceReadRuntime = vi.fn();
const inspectPortUsage = vi.fn();
const classifyPortListener = vi.fn();
const formatPortDiagnostics = vi.fn();
const pathExists = vi.fn();
const syncPluginsForUpdateChannel = vi.fn();
const updateNpmInstalledPlugins = vi.fn();
const nodeVersionSatisfiesEngine = vi.fn();
const { defaultRuntime: runtimeCapture, resetRuntimeCapture } = createCliRuntimeCapture();

vi.mock("@clack/prompts", () => ({
  confirm,
  select,
  isCancel,
  spinner,
}));

// Mock the update-runner module
vi.mock("../infra/update-runner.js", () => ({
  runGatewayUpdate: vi.fn(),
}));

// The real helper, behind a mock the tests can read: where it runs relative to the npm install
// is the point (measured 2026-12-09, Windows: npm cannot rename the package folder while this
// command's working directory is inside it).
vi.mock("../infra/update-install-dir-in-use.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../infra/update-install-dir-in-use.js")>();
  return {
    ...actual,
    leavePackageFoldersForInstall: vi.fn(actual.leavePackageFoldersForInstall),
  };
});

vi.mock("../infra/kaijibot-root.js", () => ({
  resolveKaijiBotPackageRoot: vi.fn(),
  resolveKaijiBotPackageRootSync: vi.fn(() => process.cwd()),
}));

vi.mock("../config/config.js", () => ({
  readConfigFileSnapshot: vi.fn(),
  replaceConfigFile: vi.fn(),
  resolveGatewayPort: vi.fn(() => 18789),
}));

vi.mock("../infra/update-check.js", () => {
  const compareSemverStrings = vi.fn((left: string | null, right: string | null) => {
    const parse = (value: string | null) => {
      if (!value) {
        return null;
      }
      const match = value.match(/(\d+)\.(\d+)\.(\d+)/);
      if (!match) {
        return null;
      }
      return [
        Number.parseInt(match[1] ?? "0", 10),
        Number.parseInt(match[2] ?? "0", 10),
        Number.parseInt(match[3] ?? "0", 10),
      ] as const;
    };
    const a = parse(left);
    const b = parse(right);
    if (!a || !b) {
      return null;
    }
    for (let index = 0; index < a.length; index += 1) {
      const diff = a[index] - b[index];
      if (diff !== 0) {
        return diff;
      }
    }
    return 0;
  });
  return {
    checkUpdateStatus: vi.fn(),
    compareSemverStrings,
    // Goes through the comparison above, so the tests that swap in the real comparison
    // (same-day re-releases) move this along with it.
    resolveUpdateTargetRisk: (params: {
      currentVersion: string | null;
      targetVersion: string | null;
    }) => ({
      targetUnknown: params.currentVersion != null && params.targetVersion == null,
      downgradeRisk:
        params.currentVersion != null &&
        params.targetVersion != null &&
        (compareSemverStrings(params.currentVersion, params.targetVersion) ?? 0) > 0,
    }),
    fetchNpmPackageTargetStatus: vi.fn(),
    fetchNpmTagVersion: vi.fn(),
    resolveNpmChannelTag: vi.fn(),
  };
});

vi.mock("../infra/runtime-guard.js", () => ({
  nodeVersionSatisfiesEngine,
  parseSemver: (version: string | null) => {
    if (!version) {
      return null;
    }
    const match = version.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!match) {
      return null;
    }
    return {
      major: Number.parseInt(match[1] ?? "0", 10),
      minor: Number.parseInt(match[2] ?? "0", 10),
      patch: Number.parseInt(match[3] ?? "0", 10),
    };
  },
}));

vi.mock("node:child_process", async () => {
  const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  return {
    ...actual,
    spawnSync: vi.fn(() => ({
      pid: 0,
      output: [],
      stdout: "",
      stderr: "",
      status: 0,
      signal: null,
    })),
  };
});

vi.mock("../process/exec.js", () => ({
  runCommandWithTimeout: vi.fn(),
}));

vi.mock("../utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils.js")>();
  return {
    ...actual,
    displayString: (input: string) => input,
    isRecord: (value: unknown) =>
      typeof value === "object" && value !== null && !Array.isArray(value),
    pathExists: (...args: unknown[]) => pathExists(...args),
    resolveConfigDir: () => "/tmp/kaijibot-config",
  };
});

vi.mock("../plugins/update.js", () => ({
  syncPluginsForUpdateChannel: (...args: unknown[]) => syncPluginsForUpdateChannel(...args),
  updateNpmInstalledPlugins: (...args: unknown[]) => updateNpmInstalledPlugins(...args),
}));

// Completion state lives in the real home directory; keep it out of these tests.
const completionInUse = vi.fn();
vi.mock("./completion-cli.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./completion-cli.js")>()),
  isShellCompletionInUse: (...args: unknown[]) => completionInUse(...args),
}));

vi.mock("../daemon/service.js", () => ({
  tryResolveGatewayService: vi.fn(() => ({
    isLoaded: (...args: unknown[]) => serviceLoaded(...args),
    readRuntime: (...args: unknown[]) => serviceReadRuntime(...args),
  })),
}));

vi.mock("../infra/ports.js", () => ({
  inspectPortUsage: (...args: unknown[]) => inspectPortUsage(...args),
  classifyPortListener: (...args: unknown[]) => classifyPortListener(...args),
  formatPortDiagnostics: (...args: unknown[]) => formatPortDiagnostics(...args),
}));

const findVerifiedGatewayListenerPidsOnPortSync = vi.hoisted(() =>
  vi.fn<(port: number) => number[]>(),
);
const killProcessTree = vi.hoisted(() => vi.fn());

vi.mock("../infra/gateway-processes.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../infra/gateway-processes.js")>()),
  findVerifiedGatewayListenerPidsOnPortSync: (port: number) =>
    findVerifiedGatewayListenerPidsOnPortSync(port),
}));

// The restart flow may decide to kill "stale" pids; never signal a real process from a test.
vi.mock("../process/kill-tree.js", () => ({
  killProcessTree: (...args: unknown[]) => killProcessTree(...args),
}));

const stopGatewayGracefully = vi.fn();
vi.mock("../infra/gateway-graceful-stop-client.js", () => ({
  stopGatewayGracefully: (...args: unknown[]) => stopGatewayGracefully(...args),
}));
// The Windows restart offers the token in the task script; never read the real one. The
// watchdog script sync would write into the real state dir's scripts.
const readScheduledTaskGatewayAuth = vi.fn();
const syncWatchdogScriptBeforeHold = vi.fn();
vi.mock("../daemon/schtasks.js", () => ({
  readScheduledTaskGatewayAuth: (...args: unknown[]) => readScheduledTaskGatewayAuth(...args),
  syncWatchdogScriptBeforeHold: (...args: unknown[]) => syncWatchdogScriptBeforeHold(...args),
}));

// The Windows restart holds the watchdog back with a marker in the state dir; never write one
// into a real state dir from a test.
const holdWatchdogForRestart = vi.fn();
vi.mock("../infra/watchdog-guard.js", () => ({
  holdWatchdogForRestart: (...args: unknown[]) => holdWatchdogForRestart(...args),
}));

vi.mock("./update-cli/restart-helper.js", () => ({
  prepareRestartScript: (...args: unknown[]) => prepareRestartScript(...args),
  runRestartScript: (...args: unknown[]) => runRestartScript(...args),
}));

const loadRestartModules = vi.fn();
vi.mock("./update-cli/restart-modules.js", () => ({
  loadRestartPhaseModules: (...args: unknown[]) => loadRestartModules(...args),
}));

// Mock doctor (heavy module; should not run in unit tests)
vi.mock("../commands/doctor.js", () => ({
  doctorCommand: vi.fn(),
}));
// Mock the daemon-cli module
vi.mock("./daemon-cli.js", () => ({
  runDaemonInstall: mockedRunDaemonInstall,
  runDaemonRestart: vi.fn(),
}));

// Mock the runtime
vi.mock("../runtime.js", () => ({
  defaultRuntime: runtimeCapture,
}));

const { runGatewayUpdate } = await import("../infra/update-runner.js");
const { resolveKaijiBotPackageRoot } = await import("../infra/kaijibot-root.js");
const { readConfigFileSnapshot, replaceConfigFile } = await import("../config/config.js");
const { checkUpdateStatus, fetchNpmPackageTargetStatus, fetchNpmTagVersion, resolveNpmChannelTag } =
  await import("../infra/update-check.js");
// The mock above compares major.minor.patch only. A same-day re-release differs in the suffix
// alone, so those tests run the real comparison for their duration.
const { compareSemverStrings } = await import("../infra/update-check.js");
const baseCompareSemverStrings = vi.mocked(compareSemverStrings).getMockImplementation();
if (!baseCompareSemverStrings) {
  throw new Error("the update-check mock must define compareSemverStrings");
}
const { compareSemverStrings: actualCompareSemverStrings } = await vi.importActual<
  typeof import("../infra/update-check.js")
>("../infra/update-check.js");
const { runCommandWithTimeout } = await import("../process/exec.js");
const { leavePackageFoldersForInstall } = await import("../infra/update-install-dir-in-use.js");
const { runDaemonRestart, runDaemonInstall } = await import("./daemon-cli.js");
const { doctorCommand } = await import("../commands/doctor.js");
const { defaultRuntime } = await import("../runtime.js");
const { updateCommand, updateStatusCommand, updateWizardCommand } = await import("./update-cli.js");
const updateCliShared = await import("./update-cli/shared.js");
const { resolveGitInstallDir } = updateCliShared;
const { resolveCliName } = await import("./cli-name.js");

type UpdateCliScenario = {
  name: string;
  run: () => Promise<void>;
  assert: () => void;
};

// vitest does not complain about a vi.mock path that resolves to nothing, so a typo in that
// path silently runs the real stop helper, which talks to whatever listens on the port. Fail
// here, before any test runs, unless the module really is the mock above.
beforeAll(async () => {
  const helper = await import("../infra/gateway-graceful-stop-client.js");
  expect(Object.keys(helper)).toEqual(["stopGatewayGracefully"]);
  const restartModules = await import("./update-cli/restart-modules.js");
  // vitest does not complain about a vi.mock path that resolves to nothing either; the real
  // loader would put the stop helper in reach of the tests unmocked.
  await restartModules.loadRestartPhaseModules();
  expect(loadRestartModules).toHaveBeenCalledTimes(1);
  loadRestartModules.mockClear();
});

describe("update-cli", () => {
  const fixtureRoot = "/tmp/kaijibot-update-tests";
  let fixtureCount = 0;

  const createCaseDir = (prefix: string) => {
    const dir = path.join(fixtureRoot, `${prefix}-${fixtureCount++}`);
    // Tests only need a stable path; the directory does not have to exist because all I/O is mocked.
    return dir;
  };

  const baseConfig = {} as KaijiBotConfig;
  const baseSnapshot: ConfigFileSnapshot = {
    path: "/tmp/kaijibot-config.json",
    exists: true,
    raw: "{}",
    parsed: {},
    resolved: baseConfig,
    sourceConfig: baseConfig,
    valid: true,
    config: baseConfig,
    runtimeConfig: baseConfig,
    issues: [],
    warnings: [],
    legacyIssues: [],
  };

  const setTty = (value: boolean | undefined) => {
    Object.defineProperty(process.stdin, "isTTY", {
      value,
      configurable: true,
    });
  };

  const setStdoutTty = (value: boolean | undefined) => {
    Object.defineProperty(process.stdout, "isTTY", {
      value,
      configurable: true,
    });
  };

  // The package manager the status reports, when a test needs it to differ from the detected one.
  type ReportedPackageManager = Awaited<ReturnType<typeof checkUpdateStatus>>["packageManager"];
  const mockPackageInstallStatus = (
    root: string,
    overrides: { packageManager?: ReportedPackageManager } = {},
  ) => {
    vi.mocked(resolveKaijiBotPackageRoot).mockResolvedValue(root);
    vi.mocked(checkUpdateStatus).mockResolvedValue({
      root,
      installKind: "package",
      packageManager: "npm",
      deps: {
        manager: "npm",
        status: "ok",
        lockfilePath: null,
        markerPath: null,
      },
      ...overrides,
    });
  };

  const expectUpdateCallChannel = (channel: string) => {
    const call = vi.mocked(runGatewayUpdate).mock.calls[0]?.[0];
    expect(call?.channel).toBe(channel);
    return call;
  };

  const expectPackageInstallSpec = (spec: string) => {
    expect(runGatewayUpdate).not.toHaveBeenCalled();
    expect(runCommandWithTimeout).toHaveBeenCalledWith(
      ["npm", "i", "-g", spec, "--no-fund", "--no-audit", "--loglevel=error"],
      expect.any(Object),
    );
  };

  const makeOkUpdateResult = (overrides: Partial<UpdateRunResult> = {}): UpdateRunResult =>
    ({
      status: "ok",
      mode: "git",
      steps: [],
      durationMs: 100,
      ...overrides,
    }) as UpdateRunResult;

  const runUpdateCliScenario = async (testCase: UpdateCliScenario) => {
    vi.clearAllMocks();
    await testCase.run();
    testCase.assert();
  };

  const runRestartFallbackScenario = async (params: { daemonInstall: "ok" | "fail" }) => {
    vi.mocked(runGatewayUpdate).mockResolvedValue(makeOkUpdateResult());
    if (params.daemonInstall === "fail") {
      vi.mocked(runDaemonInstall).mockRejectedValueOnce(new Error("refresh failed"));
    } else {
      vi.mocked(runDaemonInstall).mockResolvedValue(undefined);
    }
    prepareRestartScript.mockResolvedValue(null);
    serviceLoaded.mockResolvedValue(true);
    vi.mocked(runDaemonRestart).mockResolvedValue(true);

    await updateCommand({});

    expect(runDaemonInstall).toHaveBeenCalledWith({
      force: true,
      json: undefined,
    });
    expect(runDaemonRestart).toHaveBeenCalled();
  };

  const setupNonInteractiveDowngrade = async (params?: { current?: string; target?: string }) => {
    const tempDir = createCaseDir("kaijibot-update");
    setTty(false);
    readPackageVersion.mockResolvedValue(params?.current ?? "2.0.0");

    mockPackageInstallStatus(tempDir);
    vi.mocked(resolveNpmChannelTag).mockResolvedValue({
      tag: "latest",
      version: params?.target ?? "0.0.1",
    });
    vi.mocked(runGatewayUpdate).mockResolvedValue({
      status: "ok",
      mode: "npm",
      steps: [],
      durationMs: 100,
    });
    vi.mocked(defaultRuntime.error).mockClear();
    vi.mocked(defaultRuntime.exit).mockClear();

    return tempDir;
  };

  const setupUpdatedRootRefresh = (params?: {
    gatewayUpdateImpl?: () => Promise<UpdateRunResult>;
  }) => {
    const root = createCaseDir("kaijibot-updated-root");
    const entryPath = path.join(root, "dist", "entry.js");
    pathExists.mockImplementation(async (candidate: string) => candidate === entryPath);
    if (params?.gatewayUpdateImpl) {
      vi.mocked(runGatewayUpdate).mockImplementation(params.gatewayUpdateImpl);
    } else {
      vi.mocked(runGatewayUpdate).mockResolvedValue({
        status: "ok",
        mode: "npm",
        root,
        steps: [],
        durationMs: 100,
      });
    }
    serviceLoaded.mockResolvedValue(true);
    return { root, entryPath };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetRuntimeCapture();
    vi.mocked(defaultRuntime.exit).mockImplementation(() => {});
    vi.mocked(resolveKaijiBotPackageRoot).mockResolvedValue(process.cwd());
    vi.mocked(readConfigFileSnapshot).mockResolvedValue(baseSnapshot);
    vi.mocked(fetchNpmTagVersion).mockResolvedValue({
      tag: "latest",
      version: "9999.0.0",
    });
    vi.mocked(fetchNpmPackageTargetStatus).mockResolvedValue({
      target: "latest",
      version: "9999.0.0",
      nodeEngine: ">=22.14.0",
    });
    vi.mocked(resolveNpmChannelTag).mockResolvedValue({
      tag: "latest",
      version: "9999.0.0",
    });
    nodeVersionSatisfiesEngine.mockReturnValue(true);
    vi.mocked(checkUpdateStatus).mockResolvedValue({
      root: "/test/path",
      installKind: "git",
      packageManager: "pnpm",
      git: {
        root: "/test/path",
        sha: "abcdef1234567890",
        tag: "v1.2.3",
        branch: "main",
        upstream: "origin/main",
        dirty: false,
        ahead: 0,
        behind: 0,
        fetchOk: true,
      },
      deps: {
        manager: "pnpm",
        status: "ok",
        lockfilePath: "/test/path/pnpm-lock.yaml",
        markerPath: "/test/path/node_modules",
      },
      registry: {
        latestVersion: "1.2.3",
      },
    });
    vi.mocked(runCommandWithTimeout).mockResolvedValue({
      stdout: "",
      stderr: "",
      code: 0,
      signal: null,
      killed: false,
      termination: "exit",
    });
    vi.spyOn(updateCliShared, "readPackageName").mockImplementation(readPackageName);
    vi.spyOn(updateCliShared, "readPackageVersion").mockImplementation(readPackageVersion);
    vi.spyOn(updateCliShared, "resolveGlobalManager").mockImplementation(resolveGlobalManager);
    readPackageName.mockResolvedValue("kaijibot");
    readPackageVersion.mockResolvedValue("1.0.0");
    resolveGlobalManager.mockResolvedValue("npm");
    findVerifiedGatewayListenerPidsOnPortSync.mockReset();
    findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([]);
    killProcessTree.mockReset();
    stopGatewayGracefully.mockReset();
    stopGatewayGracefully.mockResolvedValue({ kind: "unreachable" });
    readScheduledTaskGatewayAuth.mockReset();
    readScheduledTaskGatewayAuth.mockResolvedValue(undefined);
    serviceLoaded.mockResolvedValue(false);
    serviceReadRuntime.mockResolvedValue({
      status: "running",
      pid: 4242,
      state: "running",
    });
    prepareRestartScript.mockResolvedValue("/tmp/kaijibot-restart-test.sh");
    runRestartScript.mockResolvedValue(undefined);
    loadRestartModules.mockReset();
    loadRestartModules.mockResolvedValue([]);
    inspectPortUsage.mockResolvedValue({
      port: 18789,
      status: "busy",
      listeners: [{ pid: 4242, command: "kaijibot-gateway" }],
      hints: [],
    });
    classifyPortListener.mockReturnValue("gateway");
    formatPortDiagnostics.mockReturnValue(["Port 18789 is already in use."]);
    pathExists.mockResolvedValue(false);
    syncPluginsForUpdateChannel.mockResolvedValue({
      changed: false,
      config: baseConfig,
      summary: {
        switchedToBundled: [],
        switchedToNpm: [],
        warnings: [],
        errors: [],
      },
    });
    completionInUse.mockResolvedValue(false);
    updateNpmInstalledPlugins.mockResolvedValue({
      changed: false,
      config: baseConfig,
      outcomes: [],
    });
    vi.mocked(runDaemonInstall).mockResolvedValue(undefined);
    vi.mocked(runDaemonRestart).mockResolvedValue(true);
    vi.mocked(doctorCommand).mockResolvedValue(undefined);
    confirm.mockResolvedValue(false);
    select.mockResolvedValue("stable");
    vi.mocked(runGatewayUpdate).mockResolvedValue(makeOkUpdateResult());
    setTty(false);
    setStdoutTty(false);
  });

  it.each([
    {
      name: "preview mode",
      run: async () => {
        vi.mocked(defaultRuntime.log).mockClear();
        serviceLoaded.mockResolvedValue(true);
        await updateCommand({ dryRun: true, channel: "beta" });
      },
      assert: () => {
        expect(replaceConfigFile).not.toHaveBeenCalled();
        expect(runGatewayUpdate).not.toHaveBeenCalled();
        expect(runDaemonInstall).not.toHaveBeenCalled();
        expect(runRestartScript).not.toHaveBeenCalled();
        expect(runDaemonRestart).not.toHaveBeenCalled();

        const logs = vi.mocked(defaultRuntime.log).mock.calls.map((call) => String(call[0]));
        expect(logs.join("\n")).toContain("Update dry-run");
        expect(logs.join("\n")).toContain("No changes were applied.");
      },
    },
    {
      name: "downgrade bypass",
      run: async () => {
        await setupNonInteractiveDowngrade();
        vi.mocked(defaultRuntime.exit).mockClear();
        await updateCommand({ dryRun: true });
      },
      assert: () => {
        expect(vi.mocked(defaultRuntime.exit).mock.calls.some((call) => call[0] === 1)).toBe(false);
        expect(runGatewayUpdate).not.toHaveBeenCalled();
      },
    },
  ] as const)("updateCommand dry-run behavior: $name", runUpdateCliScenario);

  it.each([
    {
      name: "table output",
      run: async () => {
        vi.mocked(defaultRuntime.log).mockClear();
        await updateStatusCommand({ json: false });
      },
      assert: () => {
        const logs = vi.mocked(defaultRuntime.log).mock.calls.map((call) => call[0]);
        expect(logs.join("\n")).toContain("KaijiBot update status");
      },
    },
    {
      name: "json output",
      run: async () => {
        vi.mocked(defaultRuntime.log).mockClear();
        await updateStatusCommand({ json: true });
      },
      assert: () => {
        const last = vi.mocked(defaultRuntime.writeJson).mock.calls.at(-1)?.[0];
        expect(last).toBeDefined();
        const parsed = last as Record<string, unknown>;
        const channel = parsed.channel as { value?: unknown };
        expect(channel.value).toBe("stable");
      },
    },
  ] as const)("updateStatusCommand rendering: $name", runUpdateCliScenario);

  it("parses update status --json as the subcommand option", async () => {
    const program = new Command();
    program.name("kaijibot");
    program.enablePositionalOptions();
    let seenJson = false;
    const update = program.command("update").option("--json", "", false);
    update
      .command("status")
      .option("--json", "", false)
      .action((opts) => {
        seenJson = Boolean(opts.json);
      });

    await program.parseAsync(["node", "kaijibot", "update", "status", "--json"]);

    expect(seenJson).toBe(true);
  });

  it.each([
    {
      name: "defaults to dev channel for git installs when unset",
      mode: "git" as const,
      options: {},
      prepare: async () => {},
      expectedChannel: "dev" as const,
      expectedTag: undefined as string | undefined,
    },
    {
      name: "defaults to stable channel for package installs when unset",
      options: { yes: true },
      prepare: async () => {
        const tempDir = createCaseDir("kaijibot-update");
        mockPackageInstallStatus(tempDir);
      },
      expectedChannel: undefined as "stable" | undefined,
      expectedTag: undefined as string | undefined,
    },
    {
      name: "uses stored beta channel when configured",
      mode: "git" as const,
      options: {},
      prepare: async () => {
        vi.mocked(readConfigFileSnapshot).mockResolvedValue({
          ...baseSnapshot,
          config: { update: { channel: "beta" } } as KaijiBotConfig,
        });
      },
      expectedChannel: "beta" as const,
      expectedTag: undefined as string | undefined,
    },
    {
      name: "switches git installs to package mode for explicit beta and persists it",
      mode: "git" as const,
      options: { channel: "beta" },
      prepare: async () => {},
      expectedChannel: undefined as string | undefined,
      expectedTag: undefined as string | undefined,
      expectedPersistedChannel: "beta" as const,
    },
  ])(
    "$name",
    async ({ mode, options, prepare, expectedChannel, expectedTag, expectedPersistedChannel }) => {
      await prepare();
      if (mode) {
        vi.mocked(runGatewayUpdate).mockResolvedValue(makeOkUpdateResult({ mode }));
      }

      await updateCommand(options);

      if (expectedChannel !== undefined) {
        const call = expectUpdateCallChannel(expectedChannel);
        if (expectedTag !== undefined) {
          expect(call?.tag).toBe(expectedTag);
        }
      } else {
        expect(runGatewayUpdate).not.toHaveBeenCalled();
        expect(runCommandWithTimeout).toHaveBeenCalledWith(
          ["npm", "i", "-g", "kaijibot@latest", "--no-fund", "--no-audit", "--loglevel=error"],
          expect.any(Object),
        );
      }

      if (expectedPersistedChannel !== undefined) {
        expect(replaceConfigFile).toHaveBeenCalled();
        const writeCall = vi.mocked(replaceConfigFile).mock.calls[0]?.[0] as
          | { nextConfig?: { update?: { channel?: string } } }
          | undefined;
        expect(writeCall?.nextConfig?.update?.channel).toBe(expectedPersistedChannel);
      }
    },
  );

  it("falls back to latest when beta tag is older than release", async () => {
    const tempDir = createCaseDir("kaijibot-update");

    mockPackageInstallStatus(tempDir);
    vi.mocked(readConfigFileSnapshot).mockResolvedValue({
      ...baseSnapshot,
      config: { update: { channel: "beta" } } as KaijiBotConfig,
    });
    vi.mocked(resolveNpmChannelTag).mockResolvedValue({
      tag: "latest",
      version: "1.2.3-1",
    });
    await updateCommand({});

    expect(runGatewayUpdate).not.toHaveBeenCalled();
    expect(runCommandWithTimeout).toHaveBeenCalledWith(
      ["npm", "i", "-g", "kaijibot@latest", "--no-fund", "--no-audit", "--loglevel=error"],
      expect.any(Object),
    );
  });

  it("blocks package updates when the target requires a newer Node runtime", async () => {
    mockPackageInstallStatus(createCaseDir("kaijibot-update"));
    vi.mocked(fetchNpmPackageTargetStatus).mockResolvedValue({
      target: "latest",
      version: "2026.3.23-2",
      nodeEngine: ">=22.14.0",
    });
    nodeVersionSatisfiesEngine.mockReturnValue(false);

    await updateCommand({ yes: true });

    expect(runGatewayUpdate).not.toHaveBeenCalled();
    expect(runCommandWithTimeout).not.toHaveBeenCalledWith(
      ["npm", "i", "-g", "kaijibot@latest", "--no-fund", "--no-audit", "--loglevel=error"],
      expect.any(Object),
    );
    expect(defaultRuntime.exit).toHaveBeenCalledWith(1);
    const errors = vi.mocked(defaultRuntime.error).mock.calls.map((call) => String(call[0]));
    expect(errors.join("\n")).toContain("Node ");
    expect(errors.join("\n")).toContain(
      "Bare `npm i -g kaijibot` can silently install an older compatible release.",
    );
  });

  it.each([
    {
      name: "explicit dist-tag",
      run: async () => {
        mockPackageInstallStatus(createCaseDir("kaijibot-update"));
        await updateCommand({ tag: "next" });
      },
      expectedSpec: "kaijibot@next",
    },
    {
      name: "main shorthand",
      run: async () => {
        mockPackageInstallStatus(createCaseDir("kaijibot-update"));
        await updateCommand({ yes: true, tag: "main" });
      },
      expectedSpec: "github:kaijibot/kaijibot#main",
    },
    {
      name: "explicit git package spec",
      run: async () => {
        mockPackageInstallStatus(createCaseDir("kaijibot-update"));
        await updateCommand({ yes: true, tag: "github:kaijibot/kaijibot#main" });
      },
      expectedSpec: "github:kaijibot/kaijibot#main",
    },
    {
      name: "KAIJIBOT_UPDATE_PACKAGE_SPEC override",
      run: async () => {
        mockPackageInstallStatus(createCaseDir("kaijibot-update"));
        await withEnvAsync(
          { KAIJIBOT_UPDATE_PACKAGE_SPEC: "http://10.211.55.2:8138/kaijibot-next.tgz" },
          async () => {
            await updateCommand({ yes: true, tag: "latest" });
          },
        );
      },
      expectedSpec: "http://10.211.55.2:8138/kaijibot-next.tgz",
    },
  ] as const)(
    "resolves package install specs from tags and env overrides: $name",
    async ({ run, expectedSpec }) => {
      vi.clearAllMocks();
      readPackageName.mockResolvedValue("kaijibot");
      readPackageVersion.mockResolvedValue("1.0.0");
      resolveGlobalManager.mockResolvedValue("npm");
      vi.mocked(resolveKaijiBotPackageRoot).mockResolvedValue(process.cwd());
      await run();
      expectPackageInstallSpec(expectedSpec);
    },
  );

  it("fails package updates when the installed correction version does not match the requested target", async () => {
    const tempDir = createCaseDir("kaijibot-update");
    const nodeModules = path.join(tempDir, "node_modules");
    const pkgRoot = path.join(nodeModules, "kaijibot");
    mockPackageInstallStatus(tempDir);
    await fs.mkdir(pkgRoot, { recursive: true });
    await fs.writeFile(
      path.join(pkgRoot, "package.json"),
      JSON.stringify({ name: "kaijibot", version: "2026.3.23" }),
      "utf-8",
    );
    for (const relativePath of TEST_BUNDLED_RUNTIME_SIDECAR_PATHS) {
      const absolutePath = path.join(pkgRoot, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, "export {};\n", "utf-8");
    }
    readPackageVersion.mockResolvedValue("2026.3.23");
    pathExists.mockImplementation(async (candidate: string) =>
      TEST_BUNDLED_RUNTIME_SIDECAR_PATHS.some(
        (relativePath) => candidate === path.join(pkgRoot, relativePath),
      ),
    );
    vi.mocked(runCommandWithTimeout).mockImplementation(async (argv) => {
      if (Array.isArray(argv) && argv[0] === "npm" && argv[1] === "root" && argv[2] === "-g") {
        return {
          stdout: nodeModules,
          stderr: "",
          code: 0,
          signal: null,
          killed: false,
          termination: "exit",
        };
      }
      return {
        stdout: "",
        stderr: "",
        code: 0,
        signal: null,
        killed: false,
        termination: "exit",
      };
    });

    await updateCommand({ yes: true, tag: "2026.3.23-2" });

    expect(defaultRuntime.exit).toHaveBeenCalledWith(1);
    expect(replaceConfigFile).not.toHaveBeenCalled();
    const logs = vi.mocked(defaultRuntime.log).mock.calls.map((call) => String(call[0]));
    expect(logs.join("\n")).toContain("global install verify");
    expect(logs.join("\n")).toContain("expected installed version 2026.3.23-2, found 2026.3.23");
  });

  it("uses the owning npm binary for package updates when PATH npm points elsewhere", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const brewPrefix = createCaseDir("brew-prefix");
    const brewRoot = path.join(brewPrefix, "lib", "node_modules");
    const pkgRoot = path.join(brewRoot, "kaijibot");
    const brewNpm = path.join(brewPrefix, "bin", "npm");
    const win32PrefixNpm = path.join(brewPrefix, "npm.cmd");
    const pathNpmRoot = createCaseDir("nvm-root");
    mockPackageInstallStatus(pkgRoot);
    pathExists.mockResolvedValue(false);

    vi.mocked(runCommandWithTimeout).mockImplementation(async (argv) => {
      if (!Array.isArray(argv)) {
        return {
          stdout: "",
          stderr: "",
          code: 0,
          signal: null,
          killed: false,
          termination: "exit",
        };
      }
      if (argv[0] === "npm" && argv[1] === "root" && argv[2] === "-g") {
        return {
          stdout: `${pathNpmRoot}\n`,
          stderr: "",
          code: 0,
          signal: null,
          killed: false,
          termination: "exit",
        };
      }
      if (isOwningNpmCommand(argv[0], brewPrefix) && argv[1] === "root" && argv[2] === "-g") {
        return {
          stdout: `${brewRoot}\n`,
          stderr: "",
          code: 0,
          signal: null,
          killed: false,
          termination: "exit",
        };
      }
      return {
        stdout: "",
        stderr: "",
        code: 0,
        signal: null,
        killed: false,
        termination: "exit",
      };
    });

    await fs.mkdir(path.dirname(brewNpm), { recursive: true });
    await fs.writeFile(brewNpm, "", "utf8");
    await fs.writeFile(win32PrefixNpm, "", "utf8");
    await updateCommand({ yes: true });

    platformSpy.mockRestore();

    expect(runGatewayUpdate).not.toHaveBeenCalled();
    const installCall = vi
      .mocked(runCommandWithTimeout)
      .mock.calls.find(
        ([argv]) =>
          Array.isArray(argv) &&
          isOwningNpmCommand(argv[0], brewPrefix) &&
          argv[1] === "i" &&
          argv[2] === "-g" &&
          argv[3] === "kaijibot@latest",
      );

    expect(installCall).toBeDefined();
    const installCommand = String(installCall?.[0][0] ?? "");
    expect(installCommand).not.toBe("npm");
    expect(path.isAbsolute(installCommand)).toBe(true);
    expect(path.normalize(installCommand)).toContain(path.normalize(brewPrefix));
    expect(path.normalize(installCommand)).toMatch(
      new RegExp(
        `${path
          .normalize(path.join(brewPrefix, path.sep))
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*npm(?:\\.cmd)?$`,
        "i",
      ),
    );
    expect(installCall?.[1]).toEqual(
      expect.objectContaining({
        timeoutMs: expect.any(Number),
      }),
    );
  });

  it("prepends portable Git PATH for package updates on Windows", async () => {
    const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    const tempDir = createCaseDir("kaijibot-update");
    const localAppData = createCaseDir("kaijibot-localappdata");
    const portableGitMingw = path.join(
      localAppData,
      "KaijiBot",
      "deps",
      "portable-git",
      "mingw64",
      "bin",
    );
    const portableGitUsr = path.join(
      localAppData,
      "KaijiBot",
      "deps",
      "portable-git",
      "usr",
      "bin",
    );
    await fs.mkdir(portableGitMingw, { recursive: true });
    await fs.mkdir(portableGitUsr, { recursive: true });
    mockPackageInstallStatus(tempDir);
    pathExists.mockImplementation(
      async (candidate: string) => candidate === portableGitMingw || candidate === portableGitUsr,
    );

    await withEnvAsync({ LOCALAPPDATA: localAppData }, async () => {
      await updateCommand({ yes: true });
    });

    platformSpy.mockRestore();

    const updateCall = vi
      .mocked(runCommandWithTimeout)
      .mock.calls.find(
        (call) =>
          Array.isArray(call[0]) &&
          call[0][0] === "npm" &&
          call[0][1] === "i" &&
          call[0][2] === "-g",
      );
    const updateOptions =
      typeof updateCall?.[1] === "object" && updateCall[1] !== null ? updateCall[1] : undefined;
    const mergedPath = updateOptions?.env?.Path ?? updateOptions?.env?.PATH ?? "";
    expect(mergedPath.split(path.delimiter).slice(0, 2)).toEqual([
      portableGitMingw,
      portableGitUsr,
    ]);
    expect(updateOptions?.env?.NPM_CONFIG_SCRIPT_SHELL).toBeUndefined();
    expect(updateOptions?.env?.NODE_LLAMA_CPP_SKIP_DOWNLOAD).toBe("1");
  });

  it.each([
    {
      name: "outputs JSON when --json is set",
      run: async () => {
        vi.mocked(runGatewayUpdate).mockResolvedValue(makeOkUpdateResult());
        vi.mocked(defaultRuntime.writeJson).mockClear();
        await updateCommand({ json: true });
      },
      assert: () => {
        const jsonOutput = vi.mocked(defaultRuntime.writeJson).mock.calls.at(-1)?.[0];
        expect(jsonOutput).toBeDefined();
      },
    },
    {
      name: "exits with error on failure",
      run: async () => {
        vi.mocked(runGatewayUpdate).mockResolvedValue({
          status: "error",
          mode: "git",
          reason: "rebase-failed",
          steps: [],
          durationMs: 100,
        } satisfies UpdateRunResult);
        vi.mocked(defaultRuntime.exit).mockClear();
        await updateCommand({});
      },
      assert: () => {
        expect(defaultRuntime.exit).toHaveBeenCalledWith(1);
      },
    },
  ] as const)("updateCommand reports outcomes: $name", runUpdateCliScenario);

  // Measured on a zh-CN Windows 11 machine: `kaijibot update` with no new version still ran
  // `npm i -g` (262 s), doctor (235 s), the completion cache write (238 s), a service refresh
  // (98 s) and a restart, then reinstalled the very same build.
  describe("already up to date", () => {
    const setupUpToDate = (overrides: { packageManager?: ReportedPackageManager } = {}) => {
      const tempDir = createCaseDir("kaijibot-up-to-date");
      mockPackageInstallStatus(tempDir, overrides);
      readPackageVersion.mockResolvedValue("2026.12.5-1");
      vi.mocked(resolveNpmChannelTag).mockResolvedValue({
        tag: "latest",
        version: "2026.12.5-1",
      });
      vi.mocked(defaultRuntime.exit).mockClear();
      vi.mocked(defaultRuntime.log).mockClear();
      return tempDir;
    };

    const collectLogs = () =>
      vi
        .mocked(defaultRuntime.log)
        .mock.calls.map((call) => String(call[0]))
        .join("\n");

    it("skips the reinstall, doctor, service refresh and restart", async () => {
      setupUpToDate();
      // A running supervised gateway must not be restarted for a no-op update either.
      serviceLoaded.mockResolvedValue(true);
      const completionCacheSpy = vi
        .spyOn(updateCliShared, "tryWriteCompletionCache")
        .mockResolvedValue(undefined);

      await updateCommand({});

      expect(runGatewayUpdate).not.toHaveBeenCalled();
      expect(runCommandWithTimeout).not.toHaveBeenCalled();
      expect(prepareRestartScript).not.toHaveBeenCalled();
      expect(runRestartScript).not.toHaveBeenCalled();
      expect(runDaemonRestart).not.toHaveBeenCalled();
      expect(runDaemonInstall).not.toHaveBeenCalled();
      expect(completionCacheSpy).not.toHaveBeenCalled();
      expect(vi.mocked(defaultRuntime.exit).mock.calls.some((call) => call[0] === 1)).toBe(false);
      expect(collectLogs()).toContain("already up to date");
    });

    it("still syncs plugins and persists a requested channel change", async () => {
      setupUpToDate();
      vi.mocked(readConfigFileSnapshot).mockResolvedValue({
        ...baseSnapshot,
        config: { update: { channel: "stable" } } as KaijiBotConfig,
      });

      await updateCommand({ channel: "beta" });

      expect(syncPluginsForUpdateChannel).toHaveBeenCalled();
      expect(updateNpmInstalledPlugins).toHaveBeenCalled();
      expect(replaceConfigFile).toHaveBeenCalledTimes(1);
      expect(runCommandWithTimeout).not.toHaveBeenCalled();
    });

    it("does not persist a channel that is already stored", async () => {
      setupUpToDate();
      vi.mocked(readConfigFileSnapshot).mockResolvedValue({
        ...baseSnapshot,
        config: { update: { channel: "beta" } } as KaijiBotConfig,
      });

      await updateCommand({ channel: "beta" });

      expect(replaceConfigFile).not.toHaveBeenCalled();
    });

    it("reinstalls with --force", async () => {
      setupUpToDate();

      await updateCommand({ force: true });

      expect(runCommandWithTimeout).toHaveBeenCalledWith(
        ["npm", "i", "-g", "kaijibot@latest", "--no-fund", "--no-audit", "--loglevel=error"],
        expect.any(Object),
      );
    });

    it("does not skip when the registry lookup returns no version", async () => {
      setupUpToDate();
      vi.mocked(resolveNpmChannelTag).mockResolvedValue({ tag: "latest", version: null });

      await updateCommand({ yes: true });

      expect(runCommandWithTimeout).toHaveBeenCalledWith(
        ["npm", "i", "-g", "kaijibot@latest", "--no-fund", "--no-audit", "--loglevel=error"],
        expect.any(Object),
      );
    });

    it("reinstalls a same-day re-release even when only the suffix differs", async () => {
      setupUpToDate();
      vi.mocked(resolveNpmChannelTag).mockResolvedValue({
        tag: "latest",
        version: "2026.12.5-2",
      });

      await updateCommand({});

      expect(runCommandWithTimeout).toHaveBeenCalledWith(
        ["npm", "i", "-g", "kaijibot@latest", "--no-fund", "--no-audit", "--loglevel=error"],
        expect.any(Object),
      );
    });

    it("reports the skipped reinstall as a successful JSON result", async () => {
      setupUpToDate();
      vi.mocked(defaultRuntime.writeJson).mockClear();

      await updateCommand({ json: true });

      const last = vi.mocked(defaultRuntime.writeJson).mock.calls.at(-1)?.[0] as {
        status: string;
        reason?: string;
        mode?: string;
        before?: { version?: string | null };
        after?: { version?: string | null };
        steps: unknown[];
      };
      expect(last.status).toBe("ok");
      expect(last.reason).toBe("already-latest");
      expect(last.before?.version).toBe("2026.12.5-1");
      expect(last.after?.version).toBe("2026.12.5-1");
      expect(last.steps).toEqual([]);
    });

    // The status can name a package manager that does not own the install. A real update and
    // the dry-run report the manager that does, and so does this.
    it("reports the manager that owns the install, as a real update does", async () => {
      setupUpToDate({ packageManager: "pnpm" });
      vi.mocked(defaultRuntime.writeJson).mockClear();

      await updateCommand({ json: true });

      const last = vi.mocked(defaultRuntime.writeJson).mock.calls.at(-1)?.[0] as {
        mode?: string;
      };
      expect(last.mode).toBe("npm");
    });

    it("previews the skipped reinstall in dry-run mode", async () => {
      setupUpToDate();

      await updateCommand({ dryRun: true });

      const logs = collectLogs();
      expect(logs).toContain("Skip reinstall");
      expect(logs).not.toContain("Run global package manager update");
      expect(runCommandWithTimeout).not.toHaveBeenCalled();
    });
  });

  // The doctor step was 235 s of the update on a zh-CN Windows 11 machine, nearly all of it in
  // checks that describe the machine rather than the version just installed. Marked as the
  // post-update doctor, it runs the checks an update can break or fix.
  describe("doctor after a package update", () => {
    const findDoctorCall = () => {
      const call = vi
        .mocked(runCommandWithTimeout)
        .mock.calls.find(([argv]) => Array.isArray(argv) && argv.includes("doctor"));
      return call as [string[], { env?: NodeJS.ProcessEnv } | undefined] | undefined;
    };

    const setupPackageUpdate = () => {
      const globalRoot = createCaseDir("kaijibot-doctor-step");
      mockPackageInstallStatus(globalRoot);
      // `npm root -g` answers with the directory the package was installed into.
      vi.mocked(runCommandWithTimeout).mockImplementation(async (argv) => ({
        stdout: Array.isArray(argv) && argv.includes("root") ? globalRoot : "",
        stderr: "",
        code: 0,
        signal: null,
        killed: false,
        termination: "exit",
      }));
      const entryPath = path.join(globalRoot, "kaijibot", "dist", "entry.js");
      pathExists.mockImplementation(async (candidate: string) => candidate === entryPath);
      return entryPath;
    };

    it("marks the doctor step as running inside the update", async () => {
      const entryPath = setupPackageUpdate();

      await updateCommand({ yes: true });

      const doctorCall = findDoctorCall();
      expect(doctorCall?.[0]).toEqual([
        expect.any(String),
        entryPath,
        "doctor",
        "--non-interactive",
      ]);
      expect(doctorCall?.[1]?.env).toMatchObject({ KAIJIBOT_UPDATE_IN_PROGRESS: "1" });
    });

    it("leaves the update flag out of the npm install itself", async () => {
      setupPackageUpdate();

      await updateCommand({ yes: true });

      for (const [argv, options] of vi.mocked(runCommandWithTimeout).mock.calls) {
        if (Array.isArray(argv) && argv.includes("doctor")) {
          continue;
        }
        const env = typeof options === "object" ? options?.env : undefined;
        expect(env?.KAIJIBOT_UPDATE_IN_PROGRESS, argv.join(" ")).toBeUndefined();
      }
    });
  });

  it("persists the requested channel only after a successful package update", async () => {
    const tempDir = createCaseDir("kaijibot-update");
    mockPackageInstallStatus(tempDir);

    await updateCommand({ channel: "beta", yes: true });

    const installCallIndex = vi
      .mocked(runCommandWithTimeout)
      .mock.calls.findIndex(
        (call) =>
          Array.isArray(call[0]) &&
          call[0][0] === "npm" &&
          call[0][1] === "i" &&
          call[0][2] === "-g",
      );
    expect(installCallIndex).toBeGreaterThanOrEqual(0);
    expect(replaceConfigFile).toHaveBeenCalledTimes(1);
    expect(replaceConfigFile).toHaveBeenCalledWith({
      nextConfig: {
        update: {
          channel: "beta",
        },
      },
      baseHash: undefined,
    });
    expect(
      vi.mocked(runCommandWithTimeout).mock.invocationCallOrder[installCallIndex] ?? 0,
    ).toBeLessThan(
      vi.mocked(replaceConfigFile).mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
  });

  // Measured on a zh-CN Windows 11 machine with a Scheduled Task gateway: the detached
  // restart script stops the old instance a few seconds later, while the health probe is
  // still answered by the old process, and a cold start took 5-6 minutes.
  describe("restart script follow-up", () => {
    function collectLogs() {
      return vi
        .mocked(defaultRuntime.log)
        .mock.calls.map((call) => String(call[0]))
        .join("\n");
    }

    async function runUpdateWithRestartScript() {
      const tempDir = createCaseDir("kaijibot-update-restart");
      mockPackageInstallStatus(tempDir);
      serviceLoaded.mockResolvedValue(true);
      vi.mocked(defaultRuntime.log).mockClear();
      await updateCommand({ yes: true });
    }

    it("restarts directly when the script leaves the old gateway on the port", async () => {
      findVerifiedGatewayListenerPidsOnPortSync.mockReturnValue([4242]);
      // The service reports running throughout; the old process is what holds the port.
      serviceReadRuntime.mockResolvedValue({ status: "running" });
      inspectPortUsage
        .mockResolvedValueOnce({
          port: 18789,
          status: "busy",
          listeners: [{ pid: 4242, command: "kaijibot-gateway" }],
          hints: [],
        })
        .mockResolvedValue({ port: 18789, status: "free", listeners: [], hints: [] });
      // The departure wait is time-boxed (60s); a fast clock ends it without a real wait or
      // a hot loop that would starve the test worker.
      let now = 1_000_000;
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => (now += 30_000));

      try {
        await runUpdateWithRestartScript();
      } finally {
        nowSpy.mockRestore();
      }

      const logs = collectLogs();
      expect(logs).toContain("The restart did not stop the old gateway process(es): 4242");
      expect(killProcessTree).toHaveBeenCalledWith(4242, expect.anything());
      expect(runDaemonRestart).toHaveBeenCalledTimes(1);
    });

    it("reports a still-booting gateway as started instead of a failed restart", async () => {
      // Seen once when the script is spawned; gone on the first departure poll.
      findVerifiedGatewayListenerPidsOnPortSync.mockReturnValueOnce([4242]).mockReturnValue([]);
      serviceReadRuntime.mockResolvedValue({ status: "running" });
      inspectPortUsage.mockResolvedValue({ port: 18789, status: "free", listeners: [], hints: [] });
      const utils = await import("../utils.js");
      const sleepSpy = vi.spyOn(utils, "sleep").mockResolvedValue(undefined);

      try {
        await runUpdateWithRestartScript();
      } finally {
        sleepSpy.mockRestore();
      }

      const logs = collectLogs();
      expect(logs).toContain("still booting");
      expect(logs).not.toContain("did not become healthy");
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(runDaemonRestart).not.toHaveBeenCalled();
    });

    // The detached Windows script ends the Scheduled Task a few seconds after it starts. /End
    // reaches the task's cmd.exe only, not the node processes it started, so the gateway is
    // asked to drain and exit before the script runs, and /End only meets what is left of it.
    async function onWindows<T>(run: () => Promise<T>): Promise<T> {
      const realPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: "win32", configurable: true });
      try {
        return await run();
      } finally {
        Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
      }
    }

    it("lets the gateway drain and exit before the restart script runs (Windows)", async () => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });

      await onWindows(runUpdateWithRestartScript);

      expect(stopGatewayGracefully).toHaveBeenCalledExactlyOnceWith({
        port: 18789,
        reason: "update",
      });
      expect(runRestartScript).toHaveBeenCalledTimes(1);
      expect(vi.mocked(runRestartScript).mock.invocationCallOrder[0]).toBeGreaterThan(
        stopGatewayGracefully.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
      );
    });

    // Measured 2026-12-06 on a zh-CN Windows 11: a watchdog tick between the gateway's exit and
    // the restart script's /Run started a second instance. The watchdog is held first.
    it("holds the watchdog before the gateway is asked to stop (Windows)", async () => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });

      await onWindows(runUpdateWithRestartScript);

      expect(holdWatchdogForRestart).toHaveBeenCalledExactlyOnceWith(process.env);
      expect(
        holdWatchdogForRestart.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
      ).toBeLessThan(stopGatewayGracefully.mock.invocationCallOrder[0] ?? 0);
      expect(runRestartScript).toHaveBeenCalledTimes(1);
    });

    // Measured 2026-12-07 on a zh-CN Windows 11: the service refresh was killed at its 180 s
    // before it installed the watchdog script of the new version, the old one stayed, and it
    // started a second gateway in the gap of the restart: a hold only the new script knows.
    it("brings the watchdog script up to date before it relies on the hold (Windows)", async () => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });

      await onWindows(runUpdateWithRestartScript);

      expect(syncWatchdogScriptBeforeHold).toHaveBeenCalledExactlyOnceWith(
        process.env,
        expect.any(Function),
      );
      expect(
        syncWatchdogScriptBeforeHold.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
      ).toBeLessThan(holdWatchdogForRestart.mock.invocationCallOrder[0] ?? 0);
    });

    it("says so when the watchdog script could not be brought up to date (Windows)", async () => {
      stopGatewayGracefully.mockResolvedValue({ kind: "stopped" });
      syncWatchdogScriptBeforeHold.mockImplementationOnce(async (_env, onProblem) => {
        onProblem?.("the installed watchdog script serves another task or directory");
      });

      await onWindows(runUpdateWithRestartScript);

      const logs = collectLogs();
      expect(logs).toContain(
        "The watchdog is not held for this restart: the installed watchdog script serves another task or directory",
      );
      expect(holdWatchdogForRestart).toHaveBeenCalledTimes(1);
      expect(runRestartScript).toHaveBeenCalledTimes(1);
    });

    it("brings no watchdog script up to date anywhere else", async () => {
      await runUpdateWithRestartScript();

      expect(syncWatchdogScriptBeforeHold).not.toHaveBeenCalled();
    });

    it("holds no watchdog anywhere else", async () => {
      await runUpdateWithRestartScript();

      expect(holdWatchdogForRestart).not.toHaveBeenCalled();
    });

    it("still hands the restart to the script when the stop request itself throws (Windows)", async () => {
      // Measured 2026-12-06: the request threw, and the script that stops and starts the
      // gateway never ran, so the update killed the gateway a minute later and left it down.
      stopGatewayGracefully.mockRejectedValue(
        new Error("Cannot find module './gateway-graceful-stop-client-OLD.js'"),
      );

      await onWindows(runUpdateWithRestartScript);

      expect(stopGatewayGracefully).toHaveBeenCalledTimes(1);
      expect(runRestartScript).toHaveBeenCalledTimes(1);
    });

    it("loads what the restart needs before the package under this process is replaced", async () => {
      // A module first loaded after the package manager replaced the package is looked up
      // under the new build's chunk names and is not found; the restart needs it anyway.
      await onWindows(runUpdateWithRestartScript);

      // The package manager's global install is what replaces the package under this process.
      const packageInstall = vi
        .mocked(runCommandWithTimeout)
        .mock.calls.findIndex(([argv]) => Array.isArray(argv) && argv.includes("-g"));
      expect(packageInstall).toBeGreaterThanOrEqual(0);
      expect(loadRestartModules).toHaveBeenCalledTimes(1);
      expect(loadRestartModules.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(runCommandWithTimeout).mock.invocationCallOrder[packageInstall] ??
          Number.MAX_SAFE_INTEGER,
      );
    });

    it("loads nothing for the restart when --no-restart is set", async () => {
      mockPackageInstallStatus(createCaseDir("kaijibot-update-no-restart"));
      serviceLoaded.mockResolvedValue(true);

      await updateCommand({ yes: true, restart: false });

      expect(loadRestartModules).not.toHaveBeenCalled();
    });

    it.each(["unreachable", "timeout"] as const)(
      "still hands the restart to the script when the gateway answers the stop request with %s (Windows)",
      async (kind) => {
        stopGatewayGracefully.mockResolvedValue({ kind });

        await onWindows(runUpdateWithRestartScript);

        expect(stopGatewayGracefully).toHaveBeenCalledTimes(1);
        expect(runRestartScript).toHaveBeenCalledTimes(1);
      },
    );

    it("offers the token stored in the task script, which the shell usually lacks (Windows)", async () => {
      readScheduledTaskGatewayAuth.mockResolvedValue({
        token: "task-token-123",
        password: undefined,
      });

      await onWindows(runUpdateWithRestartScript);

      expect(readScheduledTaskGatewayAuth).toHaveBeenCalledExactlyOnceWith(process.env);
      expect(stopGatewayGracefully).toHaveBeenCalledExactlyOnceWith({
        port: 18789,
        reason: "update",
        auth: { token: "task-token-123", password: undefined },
      });
      expect(runRestartScript).toHaveBeenCalledTimes(1);
    });

    it("does not ask the gateway when the legacy switch is set (Windows)", async () => {
      process.env.KAIJIBOT_WINDOWS_SERVICE_LEGACY = "1";
      try {
        await onWindows(runUpdateWithRestartScript);
      } finally {
        delete process.env.KAIJIBOT_WINDOWS_SERVICE_LEGACY;
      }

      expect(stopGatewayGracefully).not.toHaveBeenCalled();
      expect(runRestartScript).toHaveBeenCalledTimes(1);
    });

    it("does not ask the gateway anywhere else", async () => {
      await runUpdateWithRestartScript();

      expect(stopGatewayGracefully).not.toHaveBeenCalled();
      expect(runRestartScript).toHaveBeenCalledTimes(1);
    });
  });

  describe("service refresh after an update", () => {
    it("refreshes through the entry file the service resolver registers", async () => {
      // Both files run the CLI. The refresh child's entry is what the service definition ends
      // up with, so it has to be the file `gateway install` and doctor resolve as well.
      const { root } = setupUpdatedRootRefresh();
      const packageDist = path.join(root, "dist");
      pathExists.mockImplementation(async (candidate: string) =>
        ["entry.js", "index.js"].some((name) => candidate === path.join(packageDist, name)),
      );

      await updateCommand({ yes: true });

      const refreshCall = vi
        .mocked(runCommandWithTimeout)
        .mock.calls.find(([argv]) => Array.isArray(argv) && argv.includes("install"));
      expect(refreshCall?.[0]).toEqual([
        expect.any(String),
        path.join(packageDist, "entry.js"),
        "gateway",
        "install",
        "--force",
      ]);
    });
  });

  // Measured 2026-12-06 in a Scheduled Task's hidden console, which is a TTY nobody answers:
  // `update --force` sat 17 minutes on "Enable zsh shell completion for kaijibot?". Windows
  // consoles have no $SHELL, so the question was about zsh, and nothing cut it short.
  describe("shell completion after an update", () => {
    let sandbox: string;

    type UpdateRun = { shell?: string; options?: Parameters<typeof updateCommand>[0] };

    const isCompletionQuestion = (options: { message?: string } | undefined) =>
      Boolean(options?.message?.includes("shell completion"));
    const completionQuestion = () =>
      confirm.mock.calls.map(([options]) => options).find(isCompletionQuestion);
    const updateLogs = () =>
      vi
        .mocked(defaultRuntime.log)
        .mock.calls.map((call) => String(call[0]))
        .join("\n");
    // Completion state lives under the state dir and the shell profile under HOME: both are
    // pointed at a sandbox, so this machine's real completion setup is never read or changed.
    const runUpdateInShell = (params: UpdateRun) =>
      withEnvAsync(
        {
          HOME: sandbox,
          USERPROFILE: sandbox,
          KAIJIBOT_HOME: undefined,
          KAIJIBOT_STATE_DIR: path.join(sandbox, "state"),
          SHELL: params.shell,
        },
        () => updateCommand(params.options ?? {}),
      );

    beforeEach(async () => {
      sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-update-completion-"));
      setTty(true);
      mockPackageInstallStatus(createCaseDir("kaijibot-update-completion"));
    });

    afterEach(async () => {
      vi.useRealTimers();
      await fs.rm(sandbox, { recursive: true, force: true });
    });

    it.each([
      ["no $SHELL (a Windows console, a scheduler)", undefined],
      ["$SHELL naming sh", "/bin/sh"],
      ["$SHELL naming PowerShell", "pwsh.exe"],
    ])("does not ask about shell completion with %s", async (_label, shell) => {
      await runUpdateInShell({ shell });

      expect(completionQuestion()).toBeUndefined();
    });

    it("does not ask with --yes, which is documented as skipping confirmation prompts", async () => {
      await runUpdateInShell({ shell: "/bin/zsh", options: { yes: true } });

      expect(completionQuestion()).toBeUndefined();
    });

    it("gives up after twenty seconds when nobody answers and goes on as if answered No", async () => {
      // Only the deadline is simulated: the question stays open until it fires.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      confirm.mockImplementation((async (options: { signal?: AbortSignal }) => {
        if (!(options.signal instanceof AbortSignal)) {
          throw new Error("the shell completion question cannot be cut short: no abort signal");
        }
        await vi.advanceTimersByTimeAsync(20_001);
        return options.signal.aborted ? "cancel" : true;
      }) as never);

      await runUpdateInShell({ shell: "/bin/zsh" });

      expect(completionQuestion()?.signal?.aborted).toBe(true);
      expect(updateLogs()).toContain("No answer");
      expect(runDaemonRestart).toHaveBeenCalledTimes(1);
    });

    it("still asks a zsh user, and installs into the profile on Yes", async () => {
      const cachePath = path.join(sandbox, "state", "completions", `${resolveCliName()}.zsh`);
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      await fs.writeFile(cachePath, "#compdef kaijibot\n");
      // The completion checks look at files, so let the stubbed pathExists answer from disk.
      const { pathExists: pathExistsOnDisk } =
        await vi.importActual<typeof import("../utils.js")>("../utils.js");
      pathExists.mockImplementation(pathExistsOnDisk);
      confirm.mockResolvedValue(true);

      await runUpdateInShell({ shell: "/bin/zsh" });

      expect(completionQuestion()?.message).toContain("Enable zsh shell completion");
      expect(confirm.mock.calls.map(([options]) => options).filter(isCompletionQuestion)).toEqual([
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ]);
      expect(await fs.readFile(path.join(sandbox, ".zshrc"), "utf8")).toContain(
        "KaijiBot Completion",
      );
    });
  });

  it("does not persist the requested channel when the package update fails", async () => {
    const tempDir = createCaseDir("kaijibot-update");
    mockPackageInstallStatus(tempDir);
    vi.mocked(runCommandWithTimeout).mockImplementation(async (argv) => {
      if (Array.isArray(argv) && argv[0] === "npm" && argv[1] === "i" && argv[2] === "-g") {
        return {
          stdout: "",
          stderr: "install failed",
          code: 1,
          signal: null,
          killed: false,
          termination: "exit",
        };
      }
      return {
        stdout: "",
        stderr: "",
        code: 0,
        signal: null,
        killed: false,
        termination: "exit",
      };
    });

    await updateCommand({ channel: "beta", yes: true });

    expect(replaceConfigFile).not.toHaveBeenCalled();
    expect(defaultRuntime.exit).toHaveBeenCalledWith(1);
  });

  it("keeps the requested channel when plugin sync writes config after update", async () => {
    const tempDir = createCaseDir("kaijibot-update");
    mockPackageInstallStatus(tempDir);
    syncPluginsForUpdateChannel.mockImplementation(async ({ config }) => ({
      changed: true,
      config,
      summary: {
        switchedToBundled: [],
        switchedToNpm: [],
        warnings: [],
        errors: [],
      },
    }));
    updateNpmInstalledPlugins.mockImplementation(async ({ config }) => ({
      changed: false,
      config,
      outcomes: [],
    }));

    await updateCommand({ channel: "beta", yes: true });

    const lastWrite = vi.mocked(replaceConfigFile).mock.calls.at(-1)?.[0] as
      | { nextConfig?: { update?: { channel?: string } } }
      | undefined;
    expect(lastWrite?.nextConfig?.update?.channel).toBe("beta");
  });

  it("skips plugin sync in the old process after switching from package to git", async () => {
    const tempDir = createCaseDir("kaijibot-update");
    const completionCacheSpy = vi
      .spyOn(updateCliShared, "tryWriteCompletionCache")
      .mockResolvedValue(undefined);
    mockPackageInstallStatus(tempDir);
    vi.mocked(runGatewayUpdate).mockResolvedValue(
      makeOkUpdateResult({
        mode: "git",
        root: path.join(tempDir, "..", "kaijibot"),
        after: { version: "2026.4.10" },
      }),
    );
    serviceLoaded.mockResolvedValue(true);
    syncPluginsForUpdateChannel.mockRejectedValue(
      new Error("Config validation failed: old host version"),
    );

    await updateCommand({ channel: "dev", yes: true });

    expect(syncPluginsForUpdateChannel).not.toHaveBeenCalled();
    expect(replaceConfigFile).not.toHaveBeenCalled();
    expect(completionCacheSpy).not.toHaveBeenCalled();
    expect(runRestartScript).not.toHaveBeenCalled();
    expect(runDaemonRestart).not.toHaveBeenCalled();
    expect(defaultRuntime.exit).toHaveBeenCalledWith(0);
    expect(defaultRuntime.exit).not.toHaveBeenCalledWith(1);
    expect(
      vi
        .mocked(defaultRuntime.log)
        .mock.calls.map((call) => String(call[0]))
        .join("\n"),
    ).toContain(
      "Switched from a package install to a git checkout. Skipping remaining post-update work in the old CLI process; rerun follow-up commands from the new git install if needed.",
    );
  });
  it("explains why git updates cannot run with edited files", async () => {
    vi.mocked(defaultRuntime.log).mockClear();
    vi.mocked(defaultRuntime.error).mockClear();
    vi.mocked(defaultRuntime.exit).mockClear();
    vi.mocked(runGatewayUpdate).mockResolvedValue({
      status: "skipped",
      mode: "git",
      reason: "dirty",
      steps: [],
      durationMs: 100,
    } satisfies UpdateRunResult);

    await updateCommand({ channel: "dev" });

    const errors = vi.mocked(defaultRuntime.error).mock.calls.map((call) => String(call[0]));
    const logs = vi.mocked(defaultRuntime.log).mock.calls.map((call) => String(call[0]));
    expect(errors.join("\n")).toContain("Update blocked: local files are edited in this checkout.");
    expect(logs.join("\n")).toContain(
      "Git-based updates need a clean working tree before they can switch commits, fetch, or rebase.",
    );
    expect(logs.join("\n")).toContain(
      "Commit, stash, or discard the local changes, then rerun `kaijibot update`.",
    );
    expect(defaultRuntime.exit).toHaveBeenCalledWith(0);
  });
  it.each([
    {
      name: "refreshes service env when already installed",
      run: async () => {
        vi.mocked(runGatewayUpdate).mockResolvedValue({
          status: "ok",
          mode: "git",
          steps: [],
          durationMs: 100,
        } satisfies UpdateRunResult);
        vi.mocked(runDaemonInstall).mockResolvedValue(undefined);
        serviceLoaded.mockResolvedValue(true);

        await updateCommand({});
      },
      assert: () => {
        expect(runDaemonInstall).toHaveBeenCalledWith({
          force: true,
          json: undefined,
        });
        expect(runRestartScript).toHaveBeenCalled();
        expect(runDaemonRestart).not.toHaveBeenCalled();
      },
    },
    {
      name: "falls back to daemon restart when service env refresh cannot complete",
      run: async () => {
        vi.mocked(runDaemonRestart).mockResolvedValue(true);
        await runRestartFallbackScenario({ daemonInstall: "fail" });
      },
      assert: () => {
        expect(runDaemonInstall).toHaveBeenCalledWith({
          force: true,
          json: undefined,
        });
        expect(runDaemonRestart).toHaveBeenCalled();
      },
    },
    {
      name: "keeps going when daemon install succeeds but restart fallback still handles relaunch",
      run: async () => {
        vi.mocked(runDaemonRestart).mockResolvedValue(true);
        await runRestartFallbackScenario({ daemonInstall: "ok" });
      },
      assert: () => {
        expect(runDaemonInstall).toHaveBeenCalledWith({
          force: true,
          json: undefined,
        });
        expect(runDaemonRestart).toHaveBeenCalled();
      },
    },
    {
      name: "skips service env refresh when --no-restart is set",
      run: async () => {
        vi.mocked(runGatewayUpdate).mockResolvedValue(makeOkUpdateResult());
        serviceLoaded.mockResolvedValue(true);

        await updateCommand({ restart: false });
      },
      assert: () => {
        expect(runDaemonInstall).not.toHaveBeenCalled();
        expect(runRestartScript).not.toHaveBeenCalled();
        expect(runDaemonRestart).not.toHaveBeenCalled();
      },
    },
    {
      name: "skips success message when restart does not run",
      run: async () => {
        vi.mocked(runGatewayUpdate).mockResolvedValue(makeOkUpdateResult());
        vi.mocked(runDaemonRestart).mockResolvedValue(false);
        vi.mocked(defaultRuntime.log).mockClear();
        await updateCommand({ restart: true });
      },
      assert: () => {
        const logLines = vi.mocked(defaultRuntime.log).mock.calls.map((call) => String(call[0]));
        expect(logLines.some((line) => line.includes("Daemon restarted successfully."))).toBe(
          false,
        );
      },
    },
  ] as const)("updateCommand service refresh behavior: $name", runUpdateCliScenario);

  it.each([
    {
      name: "updateCommand refreshes service env from updated install root when available",
      invoke: async () => {
        await updateCommand({});
      },
      expectedOptions: (root: string) => expect.objectContaining({ cwd: root, timeoutMs: 180_000 }),
      assertExtra: () => {
        expect(runDaemonInstall).not.toHaveBeenCalled();
        expect(runRestartScript).toHaveBeenCalled();
      },
    },
    {
      name: "updateCommand asks the refresh to leave an unchanged service definition alone",
      invoke: async () => {
        await updateCommand({});
      },
      expectedOptions: (root: string) =>
        expect.objectContaining({
          cwd: root,
          timeoutMs: 180_000,
          env: expect.objectContaining({ KAIJIBOT_GATEWAY_INSTALL_SKIP_UNCHANGED: "1" }),
        }),
      assertExtra: () => {
        expect(runDaemonInstall).not.toHaveBeenCalled();
      },
    },
    {
      name: "updateCommand preserves invocation-relative service env overrides during refresh",
      invoke: async () => {
        await withEnvAsync(
          {
            KAIJIBOT_STATE_DIR: "./state",
            KAIJIBOT_CONFIG_PATH: "./config/kaijibot.json",
          },
          async () => {
            await updateCommand({});
          },
        );
      },
      expectedOptions: (root: string) =>
        expect.objectContaining({
          cwd: root,
          env: expect.objectContaining({
            KAIJIBOT_STATE_DIR: path.resolve("./state"),
            KAIJIBOT_CONFIG_PATH: path.resolve("./config/kaijibot.json"),
          }),
          timeoutMs: 180_000,
        }),
      assertExtra: () => {
        expect(runDaemonInstall).not.toHaveBeenCalled();
      },
    },
    {
      name: "updateCommand reuses the captured invocation cwd when process.cwd later fails",
      invoke: async () => {
        const originalCwd = process.cwd();
        let restoreCwd: (() => void) | undefined;
        const { root } = setupUpdatedRootRefresh({
          gatewayUpdateImpl: async () => {
            const cwdSpy = vi.spyOn(process, "cwd").mockImplementation(() => {
              throw new Error("ENOENT: current working directory is gone");
            });
            restoreCwd = () => cwdSpy.mockRestore();
            return {
              status: "ok",
              mode: "npm",
              root,
              steps: [],
              durationMs: 100,
            };
          },
        });
        try {
          await withEnvAsync(
            {
              KAIJIBOT_STATE_DIR: "./state",
            },
            async () => {
              await updateCommand({});
            },
          );
        } finally {
          restoreCwd?.();
        }
        return { originalCwd };
      },
      customSetup: true,
      expectedOptions: (_root: string, context?: { originalCwd: string }) =>
        expect.objectContaining({
          cwd: expect.any(String),
          env: expect.objectContaining({
            KAIJIBOT_STATE_DIR: path.resolve(context?.originalCwd ?? process.cwd(), "./state"),
          }),
          timeoutMs: 180_000,
        }),
      assertExtra: () => {
        expect(runDaemonInstall).not.toHaveBeenCalled();
      },
    },
  ])("$name", async (testCase) => {
    const setup = testCase.customSetup ? undefined : setupUpdatedRootRefresh();
    const context = (await testCase.invoke()) as { originalCwd: string } | undefined;
    const runCommandWithTimeoutMock = vi.mocked(runCommandWithTimeout) as unknown as {
      mock: { calls: Array<[unknown, { cwd?: string }?]> };
    };
    const root = setup?.root ?? runCommandWithTimeoutMock.mock.calls[0]?.[1]?.cwd;
    const entryPath = setup?.entryPath ?? path.join(String(root), "dist", "entry.js");

    expect(runCommandWithTimeout).toHaveBeenCalledWith(
      [expect.stringMatching(/node/), entryPath, "gateway", "install", "--force"],
      testCase.expectedOptions(String(root), context),
    );
    testCase.assertExtra();
  });

  it("updateCommand continues after doctor sub-step and clears update flag", async () => {
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      await withEnvAsync({ KAIJIBOT_UPDATE_IN_PROGRESS: undefined }, async () => {
        vi.mocked(runGatewayUpdate).mockResolvedValue(makeOkUpdateResult());
        vi.mocked(runDaemonRestart).mockResolvedValue(true);
        vi.mocked(doctorCommand).mockResolvedValue(undefined);
        vi.mocked(defaultRuntime.log).mockClear();

        await updateCommand({});

        expect(doctorCommand).toHaveBeenCalledWith(
          defaultRuntime,
          expect.objectContaining({ nonInteractive: true }),
        );
        expect(process.env.KAIJIBOT_UPDATE_IN_PROGRESS).toBeUndefined();

        const logLines = vi.mocked(defaultRuntime.log).mock.calls.map((call) => String(call[0]));
        expect(
          logLines.some((line) => line.includes("Code updated, cognition leveled up again")),
        ).toBe(true);
      });
    } finally {
      randomSpy.mockRestore();
    }
  });

  it.each([
    {
      name: "update command invalid timeout",
      run: async () => await updateCommand({ timeout: "invalid" }),
      requireTty: false,
      expectedError: "timeout",
    },
    {
      name: "update status command invalid timeout",
      run: async () => await updateStatusCommand({ timeout: "invalid" }),
      requireTty: false,
      expectedError: "timeout",
    },
    {
      name: "update wizard invalid timeout",
      run: async () => await updateWizardCommand({ timeout: "invalid" }),
      requireTty: true,
      expectedError: "timeout",
    },
    {
      name: "update wizard requires a TTY",
      run: async () => await updateWizardCommand({}),
      requireTty: false,
      expectedError: "Update wizard requires a TTY",
    },
  ] as const)(
    "validates update command invocation errors: $name",
    async ({ run, requireTty, expectedError, name }) => {
      setTty(requireTty);
      vi.mocked(defaultRuntime.error).mockClear();
      vi.mocked(defaultRuntime.exit).mockClear();

      await run();

      expect(defaultRuntime.error, name).toHaveBeenCalledWith(
        expect.stringContaining(expectedError),
      );
      expect(defaultRuntime.exit, name).toHaveBeenCalledWith(1);
    },
  );

  const expectNonInteractiveDowngradeOutcome = (params: {
    shouldExit: boolean;
    shouldRunPackageUpdate: boolean;
  }) => {
    const downgradeMessageSeen = vi
      .mocked(defaultRuntime.error)
      .mock.calls.some((call) => String(call[0]).includes("Downgrade confirmation required."));
    expect(downgradeMessageSeen).toBe(params.shouldExit);
    expect(vi.mocked(defaultRuntime.exit).mock.calls.some((call) => call[0] === 1)).toBe(
      params.shouldExit,
    );
    expect(vi.mocked(runGatewayUpdate).mock.calls.length > 0).toBe(false);
    expect(
      vi
        .mocked(runCommandWithTimeout)
        .mock.calls.some((call) => Array.isArray(call[0]) && call[0][0] === "npm"),
    ).toBe(params.shouldRunPackageUpdate);
  };

  it.each([
    {
      name: "requires confirmation without --yes",
      options: {},
      shouldExit: true,
      shouldRunPackageUpdate: false,
    },
    {
      name: "allows downgrade with --yes",
      options: { yes: true },
      shouldExit: false,
      shouldRunPackageUpdate: true,
    },
  ])("$name in non-interactive mode", async ({ options, shouldExit, shouldRunPackageUpdate }) => {
    await setupNonInteractiveDowngrade();
    await updateCommand(options);

    expectNonInteractiveDowngradeOutcome({ shouldExit, shouldRunPackageUpdate });
  });

  // Measured 2026-12-06 on the real host: the published 2026.12.6 command refused to install
  // 2026.12.6-1 ("Downgrade confirmation required."), because semver reads `-1` as a prerelease.
  it.each([
    {
      name: "2026.12.6 to 2026.12.6-1 installs without --yes",
      current: "2026.12.6",
      target: "2026.12.6-1",
      shouldExit: false,
      shouldRunPackageUpdate: true,
    },
    {
      name: "2026.12.6-1 back to 2026.12.6 is refused",
      current: "2026.12.6-1",
      target: "2026.12.6",
      shouldExit: true,
      shouldRunPackageUpdate: false,
    },
  ])(
    "same-day re-release: $name in non-interactive mode",
    async ({ current, target, shouldExit, shouldRunPackageUpdate }) => {
      await setupNonInteractiveDowngrade({ current, target });
      vi.mocked(compareSemverStrings).mockImplementation(actualCompareSemverStrings);
      try {
        await updateCommand({});
      } finally {
        vi.mocked(compareSemverStrings).mockImplementation(baseCompareSemverStrings);
      }

      expectNonInteractiveDowngradeOutcome({ shouldExit, shouldRunPackageUpdate });
    },
  );

  // Measured 2026-12-09 on the operator's other Windows computer: registry.npmjs.org answered
  // in 2-4 s, the version lookup gave it 3.5 s, and for what was an upgrade `update` printed
  // "Downgrading from 2026.12.7 to latest (unknown) can break configuration. Continue?".
  describe("a target version the registry did not name", () => {
    const NPM_INSTALL_ARGV = [
      "npm",
      "i",
      "-g",
      "kaijibot@latest",
      "--no-fund",
      "--no-audit",
      "--loglevel=error",
    ];

    const setupUnknownTarget = async () => {
      const tempDir = createCaseDir("kaijibot-update-unknown-target");
      setTty(false);
      readPackageVersion.mockResolvedValue("2026.12.7");

      mockPackageInstallStatus(tempDir);
      vi.mocked(resolveNpmChannelTag).mockResolvedValue({
        tag: "latest",
        version: null,
        error: "AbortError: This operation was aborted",
      });
      vi.mocked(defaultRuntime.error).mockClear();
      vi.mocked(defaultRuntime.exit).mockClear();
      return tempDir;
    };

    const collectErrors = () =>
      vi
        .mocked(defaultRuntime.error)
        .mock.calls.map((call) => String(call[0]))
        .join("\n");

    it("refuses without --yes and says why, without calling it a downgrade", async () => {
      await setupUnknownTarget();

      await updateCommand({});

      expect(collectErrors()).toContain(
        "The version that kaijibot@latest installs could not be determined (the registry did not answer in time)",
      );
      expect(collectErrors()).not.toContain("Downgrading from");
      expect(collectErrors()).not.toContain("Downgrade confirmation required.");
      expect(defaultRuntime.exit).toHaveBeenCalledWith(1);
      expect(runCommandWithTimeout).not.toHaveBeenCalledWith(NPM_INSTALL_ARGV, expect.any(Object));
    });

    it("asks in a TTY, and installs on yes", async () => {
      await setupUnknownTarget();
      setTty(true);
      confirm.mockResolvedValueOnce(true);

      await updateCommand({});

      const prompts = confirm.mock.calls.map(([options]) => String(options.message));
      expect(prompts.join("\n")).toContain(
        "The version that kaijibot@latest installs could not be determined: the registry did not answer in time. It may be a downgrade. Install it anyway?",
      );
      expect(runCommandWithTimeout).toHaveBeenCalledWith(NPM_INSTALL_ARGV, expect.any(Object));
    });

    it("previews it in a dry run", async () => {
      await setupUnknownTarget();
      vi.mocked(defaultRuntime.writeJson).mockClear();

      await updateCommand({ dryRun: true, json: true });

      const preview = vi.mocked(defaultRuntime.writeJson).mock.calls.at(-1)?.[0] as {
        targetVersion: string | null;
        targetUnknown: boolean;
        downgradeRisk: boolean;
        notes: string[];
      };
      expect(preview.targetVersion).toBeNull();
      expect(preview.targetUnknown).toBe(true);
      expect(preview.downgradeRisk).toBe(false);
      expect(preview.notes.join("\n")).toContain("the registry did not answer in time");
    });
  });

  // npm installs from the registry its configuration names — a mirror, where the public one is
  // slow — and the version lookup used to ask the public one regardless.
  it("looks the target version up in the registry npm is configured with", async () => {
    const tempDir = createCaseDir("kaijibot-update-registry");
    mockPackageInstallStatus(tempDir);

    await withEnvAsync({ npm_config_registry: "https://registry.npmmirror.com/" }, async () => {
      await updateCommand({ yes: true });
    });

    expect(resolveNpmChannelTag).toHaveBeenCalledWith(
      expect.objectContaining({ registry: "https://registry.npmmirror.com" }),
    );
    expect(fetchNpmPackageTargetStatus).toHaveBeenCalledWith(
      expect.objectContaining({ registry: "https://registry.npmmirror.com" }),
    );
  });

  it("reads the registry from npm's user configuration", async () => {
    const tempDir = createCaseDir("kaijibot-update-user-registry");
    mockPackageInstallStatus(tempDir);
    await fs.mkdir(tempDir, { recursive: true });
    const userNpmrc = path.join(tempDir, "user.npmrc");
    await fs.writeFile(userNpmrc, "registry=https://registry.npmmirror.com/\n");
    try {
      await withEnvAsync(
        { npm_config_registry: undefined, NPM_CONFIG_USERCONFIG: userNpmrc },
        async () => {
          await updateCommand({ dryRun: true });
        },
      );

      expect(resolveNpmChannelTag).toHaveBeenCalledWith(
        expect.objectContaining({ registry: "https://registry.npmmirror.com" }),
      );
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("asks the public registry again under KAIJIBOT_UPDATE_LOOKUP_LEGACY", async () => {
    const tempDir = createCaseDir("kaijibot-update-legacy-lookup");
    mockPackageInstallStatus(tempDir);

    await withEnvAsync(
      {
        KAIJIBOT_UPDATE_LOOKUP_LEGACY: "1",
        npm_config_registry: "https://registry.npmmirror.com/",
      },
      async () => {
        await updateCommand({ dryRun: true });
      },
    );

    expect(resolveNpmChannelTag).toHaveBeenCalledWith(
      expect.objectContaining({ registry: "https://registry.npmjs.org" }),
    );
  });

  // Measured 2026-12-09 (Windows 11): npm's first step renames the package folder, and that
  // fails with EBUSY while any process has the folder as its working directory — this command
  // included, when it was started there.
  it("moves its own working directory out of the install folder before it runs npm", async () => {
    const tempDir = createCaseDir("kaijibot-update-inside");
    mockPackageInstallStatus(tempDir);
    vi.mocked(leavePackageFoldersForInstall).mockClear();

    await updateCommand({ yes: true });

    const leave = vi.mocked(leavePackageFoldersForInstall);
    expect(leave).toHaveBeenCalledWith({
      cwd: process.cwd(),
      packageRoots: [null, tempDir],
      fallback: path.dirname(path.dirname(tempDir)),
    });
    const runCommand = vi.mocked(runCommandWithTimeout);
    const npmInstall = runCommand.mock.calls.findIndex(
      ([argv]) => Array.isArray(argv) && argv[0] === "npm" && argv[1] === "i",
    );
    expect(npmInstall).toBeGreaterThanOrEqual(0);
    expect(leave.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      runCommand.mock.invocationCallOrder[npmInstall] ?? 0,
    );
  });

  it("updateWizardCommand offers dev checkout and forwards selections", async () => {
    const tempDir = createCaseDir("kaijibot-update-wizard");
    await withEnvAsync({ KAIJIBOT_GIT_DIR: tempDir }, async () => {
      setTty(true);

      vi.mocked(checkUpdateStatus).mockResolvedValue({
        root: "/test/path",
        installKind: "package",
        packageManager: "npm",
        deps: {
          manager: "npm",
          status: "ok",
          lockfilePath: null,
          markerPath: null,
        },
      });
      select.mockResolvedValue("dev");
      confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      vi.mocked(runGatewayUpdate).mockResolvedValue({
        status: "ok",
        mode: "git",
        steps: [],
        durationMs: 100,
      });

      await updateWizardCommand({});

      const call = vi.mocked(runGatewayUpdate).mock.calls[0]?.[0];
      expect(call?.channel).toBe("dev");
    });
  });

  it("uses ~/kaijibot as the default dev checkout directory", async () => {
    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue("/tmp/oc-home");
    await withEnvAsync({ KAIJIBOT_GIT_DIR: undefined }, async () => {
      expect(resolveGitInstallDir()).toBe(path.posix.join("/tmp/oc-home", "kaijibot"));
    });
    homedirSpy.mockRestore();
  });
});

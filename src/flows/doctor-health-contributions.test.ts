import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runChannelPluginStartupMaintenance } from "../channels/plugins/lifecycle-startup.js";
import {
  maybeRepairLegacyOAuthProfileIds,
  noteAuthProfileHealth,
  noteLegacyCodexProviderOverride,
} from "../commands/doctor-auth.js";
import { noteBootstrapFileSize } from "../commands/doctor-bootstrap-size.js";
import { noteChromeMcpBrowserReadiness } from "../commands/doctor-browser.js";
import { maybeRepairBundledPluginRuntimeDeps } from "../commands/doctor-bundled-plugin-runtime-deps.js";
import { noteClaudeCliHealth } from "../commands/doctor-claude-cli.js";
import { doctorShellCompletion } from "../commands/doctor-completion.js";
import { maybeRepairLegacyCronStore } from "../commands/doctor-cron.js";
import { maybeRepairGatewayDaemon } from "../commands/doctor-gateway-daemon-flow.js";
import { checkGatewayHealth } from "../commands/doctor-gateway-health.js";
import {
  maybeRepairGatewayServiceConfig,
  maybeScanExtraGatewayServices,
} from "../commands/doctor-gateway-services.js";
import {
  maybeRepairMemoryRecallHealth,
  noteMemoryRecallHealth,
  noteMemorySearchHealth,
} from "../commands/doctor-memory-search.js";
import { maybeRepairLegacyPluginManifestContracts } from "../commands/doctor-plugin-manifests.js";
import { resolveDoctorRepairMode, type DoctorRepairMode } from "../commands/doctor-repair-mode.js";
import { maybeRepairSandboxImages, noteSandboxScopeWarnings } from "../commands/doctor-sandbox.js";
import { noteSecurityWarnings } from "../commands/doctor-security.js";
import { noteSessionLockHealth } from "../commands/doctor-session-locks.js";
import { noteStateIntegrity, noteWorkspaceBackupTip } from "../commands/doctor-state-integrity.js";
import {
  detectLegacyStateMigrations,
  runLegacyStateMigrations,
} from "../commands/doctor-state-migrations.js";
import { noteWorkspaceStatus } from "../commands/doctor-workspace-status.js";
import { shouldSuggestMemorySystem } from "../commands/doctor-workspace.js";
import { noteOpenAIOAuthTlsPrerequisites } from "../commands/oauth-tls-preflight.js";
import { buildGatewayConnectionDetails } from "../gateway/call.js";
import type { RuntimeEnv } from "../runtime.js";
import { withEnvAsync } from "../test-utils/env.js";
import {
  runDoctorHealthContributions,
  type DoctorHealthFlowContext,
} from "./doctor-health-contributions.js";

vi.mock("../channels/plugins/lifecycle-startup.js", () => ({
  runChannelPluginStartupMaintenance: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-auth.js", () => ({
  maybeRepairLegacyOAuthProfileIds: vi.fn(async (cfg: unknown) => cfg),
  noteAuthProfileHealth: vi.fn().mockResolvedValue(undefined),
  noteLegacyCodexProviderOverride: vi.fn(),
}));
vi.mock("../commands/doctor-bootstrap-size.js", () => ({
  noteBootstrapFileSize: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-bundled-plugin-runtime-deps.js", () => ({
  maybeRepairBundledPluginRuntimeDeps: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-browser.js", () => ({
  noteChromeMcpBrowserReadiness: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-claude-cli.js", () => ({
  noteClaudeCliHealth: vi.fn(),
}));
vi.mock("../commands/doctor-completion.js", () => ({
  doctorShellCompletion: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-cron.js", () => ({
  maybeRepairLegacyCronStore: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-gateway-daemon-flow.js", () => ({
  maybeRepairGatewayDaemon: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-gateway-health.js", () => ({
  checkGatewayHealth: vi.fn().mockResolvedValue({ healthOk: false }),
  probeGatewayMemoryStatus: vi.fn(),
}));
vi.mock("../commands/doctor-gateway-services.js", () => ({
  maybeScanExtraGatewayServices: vi.fn().mockResolvedValue(undefined),
  maybeRepairGatewayServiceConfig: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-memory-search.js", () => ({
  maybeRepairMemoryRecallHealth: vi.fn().mockResolvedValue(undefined),
  noteMemoryRecallHealth: vi.fn().mockResolvedValue(undefined),
  noteMemorySearchHealth: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-plugin-manifests.js", () => ({
  maybeRepairLegacyPluginManifestContracts: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-sandbox.js", () => ({
  maybeRepairSandboxImages: vi.fn(async (cfg: unknown) => cfg),
  noteSandboxScopeWarnings: vi.fn(),
}));
vi.mock("../commands/doctor-security.js", () => ({
  noteSecurityWarnings: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-session-locks.js", () => ({
  noteSessionLockHealth: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/doctor-state-integrity.js", () => ({
  noteStateIntegrity: vi.fn().mockResolvedValue(undefined),
  noteWorkspaceBackupTip: vi.fn(),
}));
vi.mock("../commands/doctor-state-migrations.js", () => ({
  detectLegacyStateMigrations: vi.fn().mockResolvedValue({ preview: [] }),
  runLegacyStateMigrations: vi.fn(),
}));
vi.mock("../commands/doctor-workspace-status.js", () => ({
  noteWorkspaceStatus: vi.fn(),
}));
vi.mock("../commands/doctor-workspace.js", () => ({
  MEMORY_SYSTEM_PROMPT: "memory prompt",
  shouldSuggestMemorySystem: vi.fn().mockResolvedValue(false),
}));
vi.mock("../commands/doctor-platform-notes.js", () => ({
  noteMacLaunchAgentOverrides: vi.fn().mockResolvedValue(undefined),
  noteMacLaunchctlGatewayEnvOverrides: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../commands/oauth-tls-preflight.js", () => ({
  noteOpenAIOAuthTlsPrerequisites: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../gateway/call.js", () => ({
  buildGatewayConnectionDetails: vi.fn(() => ({
    message: "ws://127.0.0.1:18789",
    remoteFallbackNote: null,
  })),
}));
// The unit lane does not isolate the state directory: unmocked, the final validation would read
// this machine's real config (34 s on a slow one) and a failing check could overwrite it.
vi.mock("../config/config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../config/config.js")>()),
  readConfigFileSnapshot: vi.fn().mockResolvedValue({ exists: false, valid: true, issues: [] }),
  writeConfigFile: vi.fn(),
}));

// vitest does not complain about a vi.mock path that resolves to nothing, so a typo in one of
// the paths above silently runs the real check. Fail here, before any test runs.
const MOCKED_CHECKS = [
  runChannelPluginStartupMaintenance,
  maybeRepairLegacyOAuthProfileIds,
  noteAuthProfileHealth,
  noteLegacyCodexProviderOverride,
  noteBootstrapFileSize,
  maybeRepairBundledPluginRuntimeDeps,
  noteChromeMcpBrowserReadiness,
  noteClaudeCliHealth,
  doctorShellCompletion,
  maybeRepairLegacyCronStore,
  maybeRepairGatewayDaemon,
  checkGatewayHealth,
  maybeScanExtraGatewayServices,
  maybeRepairGatewayServiceConfig,
  maybeRepairMemoryRecallHealth,
  noteMemoryRecallHealth,
  noteMemorySearchHealth,
  maybeRepairLegacyPluginManifestContracts,
  maybeRepairSandboxImages,
  noteSandboxScopeWarnings,
  noteSecurityWarnings,
  noteSessionLockHealth,
  noteStateIntegrity,
  noteWorkspaceBackupTip,
  detectLegacyStateMigrations,
  runLegacyStateMigrations,
  noteWorkspaceStatus,
  shouldSuggestMemorySystem,
  noteOpenAIOAuthTlsPrerequisites,
  buildGatewayConnectionDetails,
];
beforeAll(() => {
  for (const mocked of MOCKED_CHECKS) {
    expect(vi.isMockFunction(mocked), `${mocked.name} is not a mock`).toBe(true);
  }
});

// What the machine looks like around the install. An update changes none of it.
const MACHINE_CHECKS: Array<[string, unknown]> = [
  ["OAuth profile-id migration", maybeRepairLegacyOAuthProfileIds],
  ["auth profile status", noteAuthProfileHealth],
  ["Codex provider override", noteLegacyCodexProviderOverride],
  ["Claude CLI", noteClaudeCliHealth],
  ["sandbox", maybeRepairSandboxImages],
  ["sandbox scope warnings", noteSandboxScopeWarnings],
  ["security", noteSecurityWarnings],
  ["browser", noteChromeMcpBrowserReadiness],
  ["OAuth TLS", noteOpenAIOAuthTlsPrerequisites],
  ["skills and plugins status", noteWorkspaceStatus],
  ["bootstrap size", noteBootstrapFileSize],
  ["shell completion", doctorShellCompletion],
  ["memory recall repair", maybeRepairMemoryRecallHealth],
  ["memory search", noteMemorySearchHealth],
  ["memory recall", noteMemoryRecallHealth],
  ["workspace backup tip", noteWorkspaceBackupTip],
];

// What a new version can break, or has to bring up to date.
const UPDATE_CHECKS: Array<[string, unknown]> = [
  ["legacy state migration", detectLegacyStateMigrations],
  ["plugin manifest contracts", maybeRepairLegacyPluginManifestContracts],
  ["bundled plugin runtime deps", maybeRepairBundledPluginRuntimeDeps],
  ["state integrity", noteStateIntegrity],
  ["session locks", noteSessionLockHealth],
  ["legacy cron store", maybeRepairLegacyCronStore],
  ["gateway service config", maybeRepairGatewayServiceConfig],
  ["gateway health", checkGatewayHealth],
  ["gateway service", maybeRepairGatewayDaemon],
];

function makeRepairMode(patch: Partial<DoctorRepairMode>): DoctorRepairMode {
  return { ...resolveDoctorRepairMode({ nonInteractive: true }), ...patch };
}

describe("runDoctorHealthContributions", () => {
  let stateDir: string;
  const log = vi.fn();
  const runtime = { log, error: vi.fn() } as unknown as RuntimeEnv;

  const makeCtx = (repairMode: DoctorRepairMode): DoctorHealthFlowContext => {
    const cfg = {
      gateway: { mode: "local", auth: { mode: "token", token: "unit-test-token" } },
    } as DoctorHealthFlowContext["cfg"];
    const configPath = join(stateDir, "kaijibot.json");
    return {
      runtime,
      options: { nonInteractive: repairMode.nonInteractive },
      prompter: {
        confirm: vi.fn(async () => false),
        confirmAutoFix: vi.fn(async () => false),
        confirmAggressiveAutoFix: vi.fn(async () => false),
        confirmRuntimeRepair: vi.fn(async () => false),
        select: vi.fn(),
        shouldRepair: repairMode.shouldRepair,
        shouldForce: false,
        repairMode,
      },
      configResult: { cfg, path: configPath, shouldWriteConfig: false, sourceConfigValid: true },
      cfg,
      cfgForPersistence: structuredClone(cfg),
      sourceConfigValid: true,
      configPath,
    };
  };

  const expectRan = (checks: Array<[string, unknown]>) => {
    for (const [name, check] of checks) {
      expect(check, name).toHaveBeenCalled();
    }
  };
  const expectSkipped = (checks: Array<[string, unknown]>) => {
    for (const [name, check] of checks) {
      expect(check, name).not.toHaveBeenCalled();
    }
  };

  beforeAll(() => {
    stateDir = mkdtempSync(join(tmpdir(), "kaijibot-doctor-checks-"));
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("runs every check in a normal doctor run", async () => {
    await runDoctorHealthContributions(makeCtx(makeRepairMode({ updateInProgress: false })));

    expectRan(MACHINE_CHECKS);
    expectRan(UPDATE_CHECKS);
  });

  it("runs only the update checks in the doctor that follows an update", async () => {
    await runDoctorHealthContributions(makeCtx(makeRepairMode({ updateInProgress: true })));

    expectSkipped(MACHINE_CHECKS);
    expect(runChannelPluginStartupMaintenance).not.toHaveBeenCalled();
    expectRan(UPDATE_CHECKS);
  });

  it("keeps every check when the update's doctor may repair (--fix, --yes)", async () => {
    await runDoctorHealthContributions(
      makeCtx(makeRepairMode({ updateInProgress: true, shouldRepair: true })),
    );

    expectRan(MACHINE_CHECKS);
    expectRan(UPDATE_CHECKS);
    // Only a repairing run performs it, and it must not be held back by the reduced set.
    expect(runChannelPluginStartupMaintenance).toHaveBeenCalled();
  });

  it("keeps every check for the interactive doctor shown after an update", async () => {
    await runDoctorHealthContributions(
      makeCtx(makeRepairMode({ updateInProgress: true, nonInteractive: false })),
    );

    expectRan(MACHINE_CHECKS);
    expectRan(UPDATE_CHECKS);
  });

  it("keeps every check with KAIJIBOT_UPDATE_DOCTOR_FULL=1", async () => {
    await withEnvAsync({ KAIJIBOT_UPDATE_DOCTOR_FULL: "1" }, async () => {
      await runDoctorHealthContributions(makeCtx(makeRepairMode({ updateInProgress: true })));
    });

    expectRan(MACHINE_CHECKS);
    expectRan(UPDATE_CHECKS);
  });

  it("still hands the gateway service check its connection details", async () => {
    await runDoctorHealthContributions(makeCtx(makeRepairMode({ updateInProgress: true })));

    expect(maybeRepairGatewayDaemon).toHaveBeenCalledWith(
      expect.objectContaining({ gatewayDetailsMessage: "ws://127.0.0.1:18789" }),
    );
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __testing as registryTesting } from "../../../acp/runtime/registry.js";
import { registerAcpRuntimeBackend } from "../../../acp/runtime/registry.js";
import type { AcpRuntime, AcpRuntimeControl } from "../../../acp/runtime/types.js";
import type { KaijiBotConfig } from "../../../config/config.js";
import { buildCommandTestParams } from "../commands-spawn.test-harness.js";
import { handleAcpDoctorAction, handleAcpInstallAction } from "./diagnostics.js";

vi.mock("../../../acp/control-plane/manager.js", () => ({
  getAcpSessionManager: () => ({
    getObservabilitySnapshot: () => ({
      runtimeCache: { activeSessions: 0, idleTtlMs: 60_000, evictedTotal: 0 },
      turns: {
        active: 0,
        queueDepth: 0,
        averageLatencyMs: 0,
        maxLatencyMs: 0,
        completed: 0,
        failed: 0,
      },
      errorsByCode: {},
    }),
  }),
}));

vi.mock("../../../plugins/bundled-plugin-metadata.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../plugins/bundled-plugin-metadata.js")>()),
  resolveBundledPluginWorkspaceSourcePath: () => null,
}));

function createBackendRuntime(): AcpRuntime {
  return {
    ensureSession: vi.fn(),
    runTurn: vi.fn(async function* () {}),
    cancel: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    getCapabilities: vi.fn(async () => ({ controls: ["session/set_mode"] as AcpRuntimeControl[] })),
    doctor: vi.fn(async () => ({
      ok: true,
      message: "agy 1.6.7",
      installCommand: "agy login",
    })),
  };
}

const cfg = { acp: { enabled: true, dispatch: { enabled: true } } } as unknown as KaijiBotConfig;

describe("/acp doctor and /acp install name the backend in use, not a plugin by default", () => {
  beforeEach(() => {
    registryTesting.resetAcpRuntimeBackendsForTests();
    registerAcpRuntimeBackend({ id: "antigravity", runtime: createBackendRuntime() });
  });
  afterEach(() => {
    registryTesting.resetAcpRuntimeBackendsForTests();
  });

  it("doctor: with no backend configured, shows the registered one as the one in use", async () => {
    const result = await handleAcpDoctorAction(buildCommandTestParams("doctor", cfg), []);
    const text = result.reply?.text ?? "";
    expect(text).toContain("configuredBackend: (none)");
    expect(text).toContain("activeBackend: antigravity");
    expect(text).toContain("registeredBackend: antigravity");
    expect(text).toContain("runtimeDoctorInstall: agy login");
    expect(text).toContain("healthy: yes");
    expect(text).not.toMatch(/acpx/i);
  });

  it("install: tells what the backend in use needs, and how to enable it by name", async () => {
    const result = await handleAcpInstallAction(buildCommandTestParams("install", cfg), []);
    const text = result.reply?.text ?? "";
    expect(text).toContain("activeBackend: antigravity");
    expect(text).toContain("runtimeInstall: agy login");
    expect(text).toContain("then: kaijibot config set plugins.entries.antigravity.enabled true");
    expect(text).not.toMatch(/acpx/i);
  });

  it("with nothing registered, says so and still names no plugin", async () => {
    registryTesting.resetAcpRuntimeBackendsForTests();
    const doctor = await handleAcpDoctorAction(buildCommandTestParams("doctor", cfg), []);
    const doctorText = doctor.reply?.text ?? "";
    expect(doctorText).toContain("activeBackend: (none)");
    expect(doctorText).toContain("healthy: no");
    expect(doctorText).not.toMatch(/acpx/i);

    const install = await handleAcpInstallAction(buildCommandTestParams("install", cfg), []);
    const installText = install.reply?.text ?? "";
    expect(installText).toContain("activeBackend: (none)");
    expect(installText).not.toMatch(/acpx/i);
  });
});

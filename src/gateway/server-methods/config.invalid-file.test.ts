import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KaijiBotConfig } from "../../config/types.kaijibot.js";
import {
  createConfigHandlerHarness,
  createConfigWriteSnapshot,
  flushConfigHandlerMicrotasks,
} from "./config.test-helpers.js";

// A config file the gateway cannot parse is answered as an EMPTY config (config.get says
// valid:false). A write built from what such a snapshot holds would put that emptiness over the
// user's file — so every write refuses while the file is broken. config.patch already did;
// config.set and config.apply wrote (Control UI review, 2026-12-23: a form that saves what it
// loaded).

const readConfigFileSnapshotForWriteMock = vi.fn();
const writeConfigFileMock = vi.fn();
const validateConfigObjectWithPluginsMock = vi.fn();
const prepareSecretsRuntimeSnapshotMock = vi.fn();
const scheduleGatewaySigusr1RestartMock = vi.fn(() => ({
  scheduled: true,
  delayMs: 1_000,
  coalesced: false,
}));

vi.mock("../../config/config.js", async () => {
  const actual =
    await vi.importActual<typeof import("../../config/config.js")>("../../config/config.js");
  return {
    ...actual,
    createConfigIO: () => ({ configPath: "/tmp/kaijibot.json" }),
    readConfigFileSnapshotForWrite: readConfigFileSnapshotForWriteMock,
    validateConfigObjectWithPlugins: validateConfigObjectWithPluginsMock,
    writeConfigFile: writeConfigFileMock,
  };
});

vi.mock("../../config/runtime-schema.js", () => ({
  loadGatewayRuntimeConfigSchema: () => ({ uiHints: undefined }),
}));

vi.mock("../../secrets/runtime.js", () => ({
  prepareSecretsRuntimeSnapshot: prepareSecretsRuntimeSnapshotMock,
}));

vi.mock("../../infra/restart.js", () => ({
  scheduleGatewaySigusr1Restart: scheduleGatewaySigusr1RestartMock,
}));

const { configHandlers } = await import("./config.js");

/** The shape readConfigFileSnapshotForWrite has for a file that does not parse. */
function createBrokenConfigSnapshot() {
  const { snapshot, writeOptions } = createConfigWriteSnapshot({
    agents: { defaults: {} },
  } as unknown as KaijiBotConfig);
  return {
    snapshot: {
      ...snapshot,
      raw: null,
      parsed: null,
      sourceConfig: null,
      resolved: {},
      runtimeConfig: undefined,
      config: {},
      valid: false,
      issues: [{ path: "", message: "Unexpected token } in JSON at position 42" }],
    },
    writeOptions,
  };
}

const wholeFile = '{\n  "agents": { "defaults": {} } }\n';

describe("a config file that does not parse", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  beforeEach(() => {
    validateConfigObjectWithPluginsMock.mockImplementation((config: KaijiBotConfig) => ({
      ok: true,
      config,
    }));
    prepareSecretsRuntimeSnapshotMock.mockResolvedValue(undefined);
  });

  it("config.set refuses and writes nothing", async () => {
    readConfigFileSnapshotForWriteMock.mockResolvedValue(createBrokenConfigSnapshot());
    const { options, respond } = createConfigHandlerHarness({
      method: "config.set",
      params: { raw: wholeFile, baseHash: "base-hash" },
    });

    await configHandlers["config.set"](options);
    await flushConfigHandlerMicrotasks();

    expect(writeConfigFileMock).not.toHaveBeenCalled();
    expect(scheduleGatewaySigusr1RestartMock).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ message: "invalid config; fix before setting" }),
    );
  });

  it("config.patch refuses and writes nothing", async () => {
    readConfigFileSnapshotForWriteMock.mockResolvedValue(createBrokenConfigSnapshot());
    const { options, respond } = createConfigHandlerHarness({
      method: "config.patch",
      params: { raw: '{"agents":{"defaults":{}}}', baseHash: "base-hash" },
    });

    await configHandlers["config.patch"](options);
    await flushConfigHandlerMicrotasks();

    expect(writeConfigFileMock).not.toHaveBeenCalled();
    expect(scheduleGatewaySigusr1RestartMock).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ message: "invalid config; fix before patching" }),
    );
  });

  it("config.apply refuses and writes nothing", async () => {
    readConfigFileSnapshotForWriteMock.mockResolvedValue(createBrokenConfigSnapshot());
    const { options, respond } = createConfigHandlerHarness({
      method: "config.apply",
      params: { raw: wholeFile, baseHash: "base-hash" },
    });

    await configHandlers["config.apply"](options);
    await flushConfigHandlerMicrotasks();

    expect(writeConfigFileMock).not.toHaveBeenCalled();
    expect(scheduleGatewaySigusr1RestartMock).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(
      false,
      undefined,
      expect.objectContaining({ message: "invalid config; fix before applying" }),
    );
  });

  it("config.set writes again once the file is whole", async () => {
    const whole: KaijiBotConfig = { agents: { defaults: {} } } as unknown as KaijiBotConfig;
    readConfigFileSnapshotForWriteMock.mockResolvedValue(createConfigWriteSnapshot(whole));
    const { options, respond } = createConfigHandlerHarness({
      method: "config.set",
      params: { raw: wholeFile, baseHash: "base-hash" },
    });

    await configHandlers["config.set"](options);
    await flushConfigHandlerMicrotasks();

    expect(writeConfigFileMock).toHaveBeenCalledTimes(1);
    expect(respond.mock.calls[0]?.[0]).toBe(true);
  });
});

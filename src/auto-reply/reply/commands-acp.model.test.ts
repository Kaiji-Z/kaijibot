import { beforeEach, describe, expect, it, vi } from "vitest";
import { __testing as managerTesting } from "../../acp/control-plane/manager.js";
import { AcpRuntimeError } from "../../acp/runtime/errors.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { handleAcpCommand } from "./commands-acp.js";
import { buildCommandTestParams } from "./commands-spawn.test-harness.js";

/**
 * `/acp model` in the conversation of a bot that runs on a vendor's agent: with no id it lists
 * the models the account may run the session on; with one it switches the live session to it.
 * The session is not replaced — the conversation goes on where it was.
 */

const cfg = { acp: { enabled: true, dispatch: { enabled: true } } } as unknown as KaijiBotConfig;

const stated = {
  current: "gemini-4-neon-high",
  models: [
    { id: "gemini-4-neon-high", name: "Gemini Neon (High)" },
    { id: "gemini-4-carbon-low", name: "Gemini Carbon (Low)" },
  ],
};

const manager = {
  resolveSession: vi.fn(),
  initializeSession: vi.fn(),
  runTurn: vi.fn(),
  getSessionStatus: vi.fn(),
  releaseRuntimeHandles: vi.fn(async () => 0),
  listSessionModels: vi.fn(),
  setSessionConfigOption: vi.fn(),
};

async function run(commandBody: string) {
  const params = buildCommandTestParams(commandBody, cfg, {
    Provider: "discord",
    Surface: "discord",
  });
  return handleAcpCommand(params, true);
}

describe("/acp model", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    managerTesting.resetAcpSessionManagerForTests();
    managerTesting.setAcpSessionManagerForTests(manager);
    manager.listSessionModels.mockResolvedValue(stated);
    manager.setSessionConfigOption.mockImplementation(
      async (input: { key: string; value: string }) => ({
        [input.key]: input.value,
      }),
    );
  });

  it("lists the account's models with the one the session runs, and how to switch", async () => {
    const result = await run("/acp model");

    expect(result?.shouldContinue).toBe(false);
    expect(result?.reply?.text).toContain("gemini-4-neon-high");
    expect(result?.reply?.text).toContain("gemini-4-carbon-low");
    expect(result?.reply?.text).toContain("Gemini Carbon (Low)");
    expect(result?.reply?.text).toContain("/acp model gemini-4-carbon-low");
    // The current one is marked; the list is the session's own conversation.
    expect(result?.reply?.text).toMatch(/gemini-4-neon-high[^\n]*\(current\)/);
    expect(manager.listSessionModels).toHaveBeenCalledTimes(1);
    expect(manager.setSessionConfigOption).not.toHaveBeenCalled();
  });

  it("switches the live session to the model id, by the control that keeps the session", async () => {
    const result = await run("/acp model gemini-4-carbon-low");

    expect(manager.setSessionConfigOption).toHaveBeenCalledWith(
      expect.objectContaining({ cfg, key: "model", value: "gemini-4-carbon-low" }),
    );
    expect(result?.reply?.text).toContain("gemini-4-carbon-low");
    expect(result?.reply?.text).toContain("Updated ACP model");
  });

  it("refuses an id the account does not offer, and writes nothing", async () => {
    const result = await run("/acp model gpt-9");

    expect(manager.setSessionConfigOption).not.toHaveBeenCalled();
    expect(result?.reply?.text).toContain("gpt-9");
    expect(result?.reply?.text).toContain("gemini-4-carbon-low");
  });

  it("still writes the id as given when the backend states no models", async () => {
    manager.listSessionModels.mockRejectedValue(
      new AcpRuntimeError("ACP_BACKEND_UNSUPPORTED_CONTROL", "no list"),
    );

    const listed = await run("/acp model");
    expect(listed?.reply?.text).toContain("does not list");
    manager.setSessionConfigOption.mockClear();
    const switched = await run("/acp model some-model");

    expect(manager.setSessionConfigOption).toHaveBeenCalledWith(
      expect.objectContaining({ key: "model", value: "some-model" }),
    );
    expect(switched?.reply?.text).toContain("Updated ACP model");
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineSessionOptions } from "../../../agent-engine/session.js";
import type { KaijiBotConfig } from "../../../config/config.js";
import type { AgentContextPruningConfig } from "../../../config/types.agent-defaults.js";
import {
  cacheTtlEligibleModel,
  cleanupTempPaths,
  createContextEngineAttemptRunner,
  createContextEngineBootstrapAndAssemble,
  getHoisted,
  resetEmbeddedAttemptHarness,
} from "./attempt.spawn-workspace.test-support.js";

const MODEL_ID = "claude-sonnet-4-20250514";

function configWithPruning(contextPruning: Partial<AgentContextPruningConfig>): KaijiBotConfig {
  return {
    agents: { defaults: { contextPruning: contextPruning as AgentContextPruningConfig } },
  } as KaijiBotConfig;
}

describe("runEmbeddedAttempt hands context pruning to its session", () => {
  const tempPaths: string[] = [];

  beforeEach(() => {
    resetEmbeddedAttemptHarness();
  });

  afterEach(async () => {
    await cleanupTempPaths(tempPaths);
    vi.restoreAllMocks();
  });

  /** Runs one attempt and returns the options it built its engine session with. */
  async function sessionOptionsFor(
    attemptOverrides: Partial<
      Parameters<typeof createContextEngineAttemptRunner>[0]
    >["attemptOverrides"],
  ): Promise<EngineSessionOptions> {
    await createContextEngineAttemptRunner({
      contextEngine: createContextEngineBootstrapAndAssemble(),
      attemptOverrides,
      sessionKey: "agent:main:main:main",
      tempPaths,
    });
    const calls = getHoisted().createEngineSessionMock.mock.calls;
    expect(calls).toHaveLength(1);
    return calls[0]?.[0] as EngineSessionOptions;
  }

  it("passes the pruner as the session's transformContext in cache-ttl mode on an eligible model", async () => {
    const options = await sessionOptionsFor({
      config: configWithPruning({ mode: "cache-ttl" }),
      provider: "anthropic",
      modelId: MODEL_ID,
      model: {
        ...cacheTtlEligibleModel,
        id: MODEL_ID,
        name: "Claude Sonnet 4",
        baseUrl: "http://anthropic.invalid",
      },
    });

    expect(options.transformContext).toBeTypeOf("function");
  });

  it("passes no transformContext without the setting", async () => {
    const options = await sessionOptionsFor({ config: {} });

    expect(options.transformContext).toBeUndefined();
  });
});

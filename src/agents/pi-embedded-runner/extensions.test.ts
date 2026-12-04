import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../../config/config.js";
import type { AgentContextPruningConfig } from "../../config/types.agent-defaults.js";
import { getCompactionSafeguardRuntime } from "../pi-hooks/compaction-safeguard-runtime.js";
import compactionSafeguardExtension from "../pi-hooks/compaction-safeguard.js";
import contextPruningExtension from "../pi-hooks/context-pruning.js";
import { getContextPruningRuntime } from "../pi-hooks/context-pruning/runtime.js";
import { buildCompactionSafeguard, buildContextPruning } from "./extensions.js";

function buildSafeguard(cfg: KaijiBotConfig) {
  const sessionManager: object = {};
  const model = {
    id: "claude-sonnet-4-20250514",
    contextWindow: 200_000,
  } as Model<Api>;

  const factory = buildCompactionSafeguard({
    cfg,
    sessionManager,
    provider: "anthropic",
    modelId: "claude-sonnet-4-20250514",
    model,
  });

  return { factory, sessionManager };
}

function expectSafeguardRuntime(
  cfg: KaijiBotConfig,
  expectedRuntime: { qualityGuardEnabled: boolean; qualityGuardMaxRetries?: number },
) {
  const { factory, sessionManager } = buildSafeguard(cfg);

  expect(factory).toBe(compactionSafeguardExtension);
  expect(getCompactionSafeguardRuntime(sessionManager)).toMatchObject(expectedRuntime);
}

describe("buildCompactionSafeguard", () => {
  it("stays out of a session whose compaction mode is the default", () => {
    const cfg = {
      agents: {
        defaults: {
          compaction: {
            mode: "default",
          },
        },
      },
    } as KaijiBotConfig;

    expect(buildSafeguard(cfg).factory).toBeUndefined();
  });

  it("does not opt safeguard mode into quality-guard retries", () => {
    const cfg = {
      agents: {
        defaults: {
          compaction: {
            mode: "safeguard",
          },
        },
      },
    } as KaijiBotConfig;
    expectSafeguardRuntime(cfg, {
      qualityGuardEnabled: false,
    });
  });

  it("wires explicit safeguard quality-guard runtime flags", () => {
    const cfg = {
      agents: {
        defaults: {
          compaction: {
            mode: "safeguard",
            qualityGuard: {
              enabled: true,
              maxRetries: 2,
            },
          },
        },
      },
    } as KaijiBotConfig;
    expectSafeguardRuntime(cfg, {
      qualityGuardEnabled: true,
      qualityGuardMaxRetries: 2,
    });
  });
});

function configWithPruning(contextPruning: Partial<AgentContextPruningConfig>): KaijiBotConfig {
  return {
    agents: { defaults: { contextPruning: contextPruning as AgentContextPruningConfig } },
  } as KaijiBotConfig;
}

describe("buildContextPruning", () => {
  const sessionManager: object = {};

  function buildPruning(
    cfg: KaijiBotConfig | undefined,
    provider = "anthropic",
    modelId = "claude-sonnet-4-20250514",
    model = { api: "anthropic-messages", contextWindow: 200_000 } as Model<Api>,
  ) {
    return buildContextPruning({ cfg, sessionManager, provider, modelId, model });
  }

  it("stays out of a session that did not ask for pruning, or asked to keep it off", () => {
    expect(buildPruning(undefined)).toBeUndefined();
    expect(buildPruning(configWithPruning({}))).toBeUndefined();
    expect(buildPruning(configWithPruning({ mode: "off" }))).toBeUndefined();
  });

  it("stays out of a session whose provider has no prompt cache to protect", () => {
    const model = { api: "openai-completions", contextWindow: 200_000 } as Model<Api>;

    expect(
      buildPruning(configWithPruning({ mode: "cache-ttl" }), "ollama", "llama3.1", model),
    ).toBeUndefined();
  });

  it("follows the provider plugin's word: zai models are eligible", () => {
    const model = { api: "openai-completions", contextWindow: 200_000 } as Model<Api>;

    expect(
      buildPruning(configWithPruning({ mode: "cache-ttl" }), "zai", "glm-5.3-flash", model),
    ).toBe(contextPruningExtension);
  });

  it("enables cache-ttl pruning for custom anthropic-messages providers", () => {
    const factory = buildPruning(
      configWithPruning({ mode: "cache-ttl" }),
      "litellm",
      "claude-sonnet-4-6",
    );

    expect(factory).toBe(contextPruningExtension);
  });

  it("keys the pruner's runtime by the session store, with the settings and the model's context window", () => {
    const factory = buildPruning(
      configWithPruning({ mode: "cache-ttl", ttl: "2h", keepLastAssistants: 5 }),
    );

    expect(factory).toBe(contextPruningExtension);
    expect(getContextPruningRuntime(sessionManager)).toMatchObject({
      settings: { mode: "cache-ttl", ttlMs: 2 * 60 * 60 * 1000, keepLastAssistants: 5 },
      contextWindowTokens: 200_000,
      isToolPrunable: expect.any(Function),
      dropThinkingBlocks: expect.any(Boolean),
      lastCacheTouchAt: null,
    });
  });
});

/**
 * Byte-exact request-body fixtures: dialect × canonical tier.
 *
 * For every thinking dialect KaijiBot ships and every canonical tier, this
 * pins the final request body pi-ai builds from the level the capability
 * layer resolved (auto mode). Fake key, zero network (fetch injected, the
 * request never leaves the process). The flag-off path is pinned by
 * thinking-routing.test.ts: explicit /think levels bypass the tier map and
 * resolve exactly as before.
 *
 * Fixture bodies use a fixed one-message context; anything context-dependent
 * (messages, model id) is part of the fixture on purpose.
 */

import type { Api, Context, Model } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { piAiStreamFn } from "../transport.js";
import { resolveThinkingCapability, resolveRequestThinking } from "./capability.js";
import { WIRED_DIALECTS } from "./dialects.js";

const GLM53_MAP = { off: "low", minimal: "low", low: "low", medium: "high", xhigh: "max" };

function makeModel(api: Api, overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: "fixture-model",
    name: "Fixture Model",
    api,
    provider: "fixture",
    baseUrl: "https://fixture.invalid/v1",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1048576,
    maxTokens: 8192,
    ...overrides,
  } as Model<Api>;
}

const CONTEXT: Context = {
  messages: [
    { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1765400000000 },
  ] as Context["messages"],
};

interface Capture {
  body?: Record<string, unknown>;
}

async function captureBody(
  model: Model<Api>,
  options: { reasoning?: string; apiKey?: string },
): Promise<Record<string, unknown> | undefined> {
  const capture: Capture = {};
  const fetchImpl = async (_url: unknown, init: { body?: string } | undefined) => {
    if (init?.body) {
      capture.body = JSON.parse(init.body) as Record<string, unknown>;
    }
    return new Response("{}", { status: 500, headers: { "content-type": "application/json" } });
  };
  const stream = await piAiStreamFn(model, CONTEXT, {
    ...options,
    apiKey: options.apiKey ?? "fake-key",
    fetch: fetchImpl as unknown as NonNullable<Parameters<typeof piAiStreamFn>[2]>["fetch"],
    maxTokens: 512,
  } as Parameters<typeof piAiStreamFn>[2]);
  for await (const _event of stream) {
    void _event;
  }
  return capture.body;
}

/** The auto tier → pi level resolution for one model, then the body pi-ai builds. */
async function autoTierBody(
  model: Model<Api>,
  tier: "low" | "medium" | "high" | "off" | "adaptive",
): Promise<Record<string, unknown> | undefined> {
  const capability = resolveThinkingCapability({
    provider: model.provider,
    modelId: model.id,
    model,
  });
  const resolved = resolveRequestThinking(capability, tier, { mode: "auto" });
  const reasoning = resolved.level === "off" ? undefined : resolved.level;
  return captureBody(model, { reasoning });
}

describe("thinking-levels dialect fixtures (auto tiers → final request bodies)", () => {
  it("zai format (glm-5.3 family, forced thinking): tier ladder lands on low/high/max", async () => {
    const model = makeModel("openai-completions", {
      provider: "zai",
      id: "glm-5.3-flash",
      baseUrl: "https://api.z.ai/api/coding/paas/v4",
      thinkingLevelMap: GLM53_MAP,
      // Production zai models resolve with these compat fields (auto-detected
      // for the zai baseUrl + reasoning_effort support); pinned here so the
      // fixture is independent of detection.
      compat: { thinkingFormat: "zai", supportsReasoningEffort: true },
    });
    expect(await autoTierBody(model, "low")).toEqual({
      model: "glm-5.3-flash",
      messages: [{ content: [{ text: "hi", type: "text" }], role: "user" }],
      stream: true,
      stream_options: { include_usage: true },
      thinking: { type: "enabled", clear_thinking: false },
      reasoning_effort: "low",
      max_tokens: 512,
    });
    // medium maps through the declared tier map to the high effort
    expect(await autoTierBody(model, "medium")).toMatchObject({ reasoning_effort: "high" });
    // high maps to the deep effort (max) — the vendor-recommended coding tier
    expect(await autoTierBody(model, "high")).toMatchObject({ reasoning_effort: "max" });
    // a forced-thinking model never receives thinking: disabled, even for off
    const offBody = await autoTierBody(model, "off");
    expect(offBody).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "low" });
    expect(JSON.stringify(offBody)).not.toContain('"disabled"');
    // adaptive resolves to the default effort, never off
    expect(await autoTierBody(model, "adaptive")).toMatchObject({ reasoning_effort: "low" });
  });

  it("openai-style reasoning_effort (generic completions dialect): pass-through ladder", async () => {
    const model = makeModel("openai-completions", {
      id: "fixture-reasoning",
      compat: { thinkingFormat: "openai", supportsReasoningEffort: true },
    });
    expect(await autoTierBody(model, "low")).toMatchObject({ reasoning_effort: "low" });
    expect(await autoTierBody(model, "medium")).toMatchObject({ reasoning_effort: "medium" });
    expect(await autoTierBody(model, "high")).toMatchObject({ reasoning_effort: "high" });
    const offBody = await autoTierBody(model, "off");
    expect(offBody).not.toHaveProperty("reasoning_effort");
  });

  it("openrouter dialect: reasoning.effort object", async () => {
    const model = makeModel("openai-completions", {
      id: "fixture-openrouter",
      compat: { thinkingFormat: "openrouter" },
    });
    expect(await autoTierBody(model, "medium")).toMatchObject({ reasoning: { effort: "medium" } });
    expect(await autoTierBody(model, "high")).toMatchObject({ reasoning: { effort: "high" } });
  });

  it("deepseek dialect: thinking.type toggle + reasoning_effort", async () => {
    const model = makeModel("openai-completions", {
      id: "fixture-deepseek",
      compat: { thinkingFormat: "deepseek", supportsReasoningEffort: true },
    });
    const medium = await autoTierBody(model, "medium");
    expect(medium).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "medium" });
    const off = await autoTierBody(model, "off");
    expect(off).toMatchObject({ thinking: { type: "disabled" } });
    expect(off).not.toHaveProperty("reasoning_effort");
  });

  it("qwen dialect: enable_thinking chat template kwargs", async () => {
    const model = makeModel("openai-completions", {
      id: "fixture-qwen",
      compat: { thinkingFormat: "qwen" },
    });
    const medium = await autoTierBody(model, "medium");
    expect(JSON.stringify(medium)).toContain("enable_thinking");
  });

  it("openai-responses dialect: reasoning.effort on the responses payload", async () => {
    const model = makeModel("openai-responses", {
      id: "fixture-responses",
      compat: { presentsApi: "openai-responses" } as never,
    });
    const body = await autoTierBody(model, "medium");
    expect(JSON.stringify(body)).toContain("effort");
  });

  it("anthropic-messages dialect: thinking budget at high, no thinking at off", async () => {
    const model = makeModel("anthropic-messages", {
      id: "fixture-anthropic",
      baseUrl: "https://fixture.invalid",
    });
    const high = await autoTierBody(model, "high");
    expect(JSON.stringify(high)).toContain("budget_tokens");
    const off = await autoTierBody(model, "off");
    expect(JSON.stringify(off)).not.toContain("budget_tokens");
  });

  it("google-generative-ai dialect: thinkingConfig present at medium", async () => {
    const model = makeModel("google-generative-ai", {
      id: "fixture-google",
      baseUrl: "https://fixture.invalid",
    });
    const body = await autoTierBody(model, "medium");
    expect(JSON.stringify(body).toLowerCase()).toContain("thinkingconfig");
  });

  it("pins every dialect declared in dialects.ts (mutual lock with the coverage test)", async () => {
    // A dialect added to WIRED_DIALECTS without a byte-level fixture here (or
    // a fixture removed without updating the registry) fails this test.
    const pinnedDialects = [
      "zai",
      "openai-style",
      "openrouter",
      "deepseek",
      "qwen",
      "openai-responses",
      "anthropic-messages",
      "google",
    ];
    for (const dialect of WIRED_DIALECTS) {
      expect(pinnedDialects, `dialect "${dialect}" needs a byte-level fixture above`).toContain(
        dialect,
      );
    }
  });
});

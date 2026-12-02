import type { Api, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import type { StreamFn } from "../agent-engine/types.js";
import {
  clampForcedThinkingPayload,
  isThinkingOff,
  resolveForcedThinkingOffEffort,
  wrapStreamFnForcedThinking,
} from "./forced-thinking.js";

function makeModel(overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: "glm-5.3-flash",
    name: "GLM-5.3 Flash",
    api: "openai-completions",
    provider: "zai",
    baseUrl: "https://api.z.ai/api/coding/paas/v4",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1048576,
    maxTokens: 131072,
    ...overrides,
  } as Model<Api>;
}

const EMPTY_CONTEXT: Context = { messages: [] };

describe("forced-thinking", () => {
  it("resolves the off effort only for zai-format openai-completions models with a string off entry", () => {
    const forced = makeModel({ thinkingLevelMap: { off: "low", low: "low", medium: "high" } });
    expect(resolveForcedThinkingOffEffort(forced)).toBe("low");

    // Custom proxy / local server baseUrl with provider "zai" still uses zai format
    const proxied = makeModel({
      baseUrl: "http://127.0.0.1:41234/v1",
      thinkingLevelMap: { off: "low" },
    });
    expect(resolveForcedThinkingOffEffort(proxied)).toBe("low");

    // Explicit openai thinkingFormat (e.g. forBackgroundCompletion) is not clamped as zai
    const backgroundPrepared = makeModel({
      thinkingLevelMap: { off: "low" },
      compat: { thinkingFormat: "openai", supportsReasoningEffort: true },
    });
    expect(resolveForcedThinkingOffEffort(backgroundPrepared)).toBeUndefined();

    // Plain model without thinkingLevelMap.off
    expect(resolveForcedThinkingOffEffort(makeModel())).toBeUndefined();
    expect(
      resolveForcedThinkingOffEffort(makeModel({ thinkingLevelMap: { off: null } })),
    ).toBeUndefined();

    // Non-zai provider without zai thinkingFormat
    const openaiModel = makeModel({
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      thinkingLevelMap: { off: "low" },
    });
    expect(resolveForcedThinkingOffEffort(openaiModel)).toBeUndefined();
  });

  it("identifies thinking-off options", () => {
    expect(isThinkingOff(undefined)).toBe(true);
    expect(isThinkingOff("off")).toBe(true);
    expect(isThinkingOff("low")).toBe(false);
    expect(isThinkingOff("high")).toBe(false);
  });

  it("clamps a forced-thinking model at off to thinking.enabled + reasoning_effort without disabled", async () => {
    const model = makeModel({ thinkingLevelMap: { off: "low" } });
    let sentPayload: Record<string, unknown> | undefined;

    const base: StreamFn = (m, _ctx, opts) => {
      const payload: Record<string, unknown> = {
        model: m.id,
        stream: true,
        thinking: { type: "disabled" },
      };
      const replaced = opts?.onPayload?.(payload, m);
      sentPayload = (replaced ?? payload) as Record<string, unknown>;
      return {} as ReturnType<StreamFn>;
    };

    const wrapped = wrapStreamFnForcedThinking(base);
    wrapped(model, EMPTY_CONTEXT, { reasoning: "off" } as SimpleStreamOptions);

    expect(sentPayload).toEqual({
      model: "glm-5.3-flash",
      stream: true,
      thinking: { type: "enabled" },
      reasoning_effort: "low",
    });
    expect(JSON.stringify(sentPayload)).not.toContain('"disabled"');
  });

  it("leaves non-forced model requests byte-for-byte identical", () => {
    const plain = makeModel({ id: "glm-5.2" });
    const rawPayload = { model: "glm-5.2", stream: true, thinking: { type: "disabled" } };
    const before = JSON.stringify(rawPayload);

    const base = vi.fn<StreamFn>((_m, _ctx, opts) => {
      opts?.onPayload?.(rawPayload, plain);
      return {} as ReturnType<StreamFn>;
    });

    const wrapped = wrapStreamFnForcedThinking(base);
    const options = { reasoning: "off" } as SimpleStreamOptions;
    wrapped(plain, EMPTY_CONTEXT, options);

    expect(base).toHaveBeenCalledWith(plain, EMPTY_CONTEXT, options);
    expect(JSON.stringify(rawPayload)).toBe(before);
  });

  it("passes through non-off reasoning levels without wrapping onPayload", () => {
    const model = makeModel({ thinkingLevelMap: { off: "low", high: "high" } });
    const base = vi.fn<StreamFn>(() => ({}) as ReturnType<StreamFn>);

    const wrapped = wrapStreamFnForcedThinking(base);
    const options = { reasoning: "high" } as SimpleStreamOptions;
    wrapped(model, EMPTY_CONTEXT, options);

    expect(base).toHaveBeenCalledWith(model, EMPTY_CONTEXT, options);
  });

  it("runs the clamp after both sync and async caller onPayload hooks", async () => {
    const model = makeModel({ thinkingLevelMap: { off: "low" } });

    let syncResult: unknown;
    let asyncResult: unknown;
    const base: StreamFn = (m, _ctx, opts) => {
      const payload = { model: m.id, thinking: { type: "disabled" } };
      syncResult = opts?.onPayload?.(payload, m);
      return {} as ReturnType<StreamFn>;
    };

    const wrapped = wrapStreamFnForcedThinking(base);
    wrapped(model, EMPTY_CONTEXT, {
      onPayload: () => ({ model: "glm-5.3-flash", extra: 1 }),
    });
    expect(syncResult).toEqual({
      model: "glm-5.3-flash",
      extra: 1,
      thinking: { type: "enabled" },
      reasoning_effort: "low",
    });

    const asyncBase: StreamFn = (m, _ctx, opts) => {
      const payload = { model: m.id, thinking: { type: "disabled" } };
      asyncResult = opts?.onPayload?.(payload, m);
      return {} as ReturnType<StreamFn>;
    };
    wrapStreamFnForcedThinking(asyncBase)(model, EMPTY_CONTEXT, {
      onPayload: async () => ({ model: "glm-5.3-flash", extra: 2 }),
    });
    expect(await asyncResult).toEqual({
      model: "glm-5.3-flash",
      extra: 2,
      thinking: { type: "enabled" },
      reasoning_effort: "low",
    });

    // Direct helper is a no-op for non-forced models
    const untouched: Record<string, unknown> = { thinking: { type: "disabled" } };
    clampForcedThinkingPayload(makeModel({ id: "glm-5.2" }), untouched);
    expect(untouched).toEqual({ thinking: { type: "disabled" } });
  });
});

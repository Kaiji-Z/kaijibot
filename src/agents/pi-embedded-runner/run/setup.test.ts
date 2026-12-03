import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../../../config/config.js";
import type { ProviderRuntimeModel } from "../../../plugins/types.js";
import { resolveEffectiveRuntimeModel } from "./setup.js";

const VISION_MODEL = {
  id: "glm-5.3-flash",
  name: "GLM-5.3 Flash",
  api: "openai-completions",
  provider: "zai",
  baseUrl: "https://api.z.ai/api/paas/v4",
  reasoning: true,
  input: ["text", "image"],
  contextWindow: 200_000,
  maxTokens: 8192,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
} as unknown as ProviderRuntimeModel;

function configWith(defaults: Record<string, unknown>): KaijiBotConfig {
  return { agents: { defaults } } as KaijiBotConfig;
}

describe("resolveEffectiveRuntimeModel", () => {
  it("hands a vision-capable model through unchanged while native vision is on", () => {
    for (const cfg of [undefined, configWith({}), configWith({ nativeVision: true })]) {
      const resolved = resolveEffectiveRuntimeModel({
        cfg,
        provider: "zai",
        modelId: VISION_MODEL.id,
        runtimeModel: VISION_MODEL,
      });
      // The very same object: nothing downstream sees a copy.
      expect(resolved.effectiveModel).toBe(VISION_MODEL);
      expect(resolved.effectiveModel.input).toEqual(["text", "image"]);
    }
  });

  it("hides the image input when native vision is switched off, without touching the runtime model", () => {
    const resolved = resolveEffectiveRuntimeModel({
      cfg: configWith({ nativeVision: false }),
      provider: "zai",
      modelId: VISION_MODEL.id,
      runtimeModel: VISION_MODEL,
    });
    expect(resolved.effectiveModel.input).toEqual(["text"]);
    expect(resolved.effectiveModel).toEqual({ ...VISION_MODEL, input: ["text"] });
    expect(VISION_MODEL.input).toEqual(["text", "image"]);
    expect(resolved.ctxInfo.tokens).toBe(200_000);
  });

  it("composes the rollback with the contextTokens cap", () => {
    const cappedOnly = resolveEffectiveRuntimeModel({
      cfg: configWith({ contextTokens: 100_000 }),
      provider: "zai",
      modelId: VISION_MODEL.id,
      runtimeModel: VISION_MODEL,
    });
    expect(cappedOnly.effectiveModel.contextWindow).toBe(100_000);
    expect(cappedOnly.effectiveModel.input).toEqual(["text", "image"]);

    const both = resolveEffectiveRuntimeModel({
      cfg: configWith({ contextTokens: 100_000, nativeVision: false }),
      provider: "zai",
      modelId: VISION_MODEL.id,
      runtimeModel: VISION_MODEL,
    });
    expect(both.effectiveModel.contextWindow).toBe(100_000);
    expect(both.effectiveModel.input).toEqual(["text"]);
  });
});

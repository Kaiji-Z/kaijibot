import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KaijiBotConfig } from "../../../config/config.js";
import {
  recordVisionCapability,
  resetVisionCapabilityCacheForTest,
} from "../../../media-understanding/vision-capability.js";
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

const TEXT_ONLY_MODEL = {
  ...VISION_MODEL,
  id: "glm-5.3",
  name: "GLM-5.3",
  input: ["text"],
} as unknown as ProviderRuntimeModel;

describe("resolveEffectiveRuntimeModel — image input beyond the declaration", () => {
  let cacheDir: string;
  let cacheFile: string;
  let recorded = false;

  beforeEach(() => {
    cacheDir = mkdtempSync(path.join(tmpdir(), "kb-setup-vision-"));
    cacheFile = path.join(cacheDir, "vision-capabilities.json");
    resetVisionCapabilityCacheForTest(cacheFile);
    recorded = false;
  });

  afterEach(async () => {
    // Let a queued cache write land before its directory goes away.
    if (recorded) {
      await vi.waitFor(() => {
        expect(existsSync(cacheFile)).toBe(true);
      });
    }
    resetVisionCapabilityCacheForTest(null);
    rmSync(cacheDir, { recursive: true, force: true });
  });

  function learnWhatRequestsShowed(supportsImage: boolean): void {
    recorded = true;
    recordVisionCapability({
      provider: "zai",
      modelId: TEXT_ONLY_MODEL.id,
      supportsImage,
      reason: "test",
    });
  }

  it("hides the image input of a declared vision model that rejected images in a real request", () => {
    recorded = true;
    recordVisionCapability({
      provider: "zai",
      modelId: VISION_MODEL.id,
      supportsImage: false,
      reason: "test",
    });
    const resolved = resolveEffectiveRuntimeModel({
      cfg: undefined,
      provider: "zai",
      modelId: VISION_MODEL.id,
      runtimeModel: VISION_MODEL,
    });
    expect(resolved.effectiveModel.input).toEqual(["text"]);
    expect(VISION_MODEL.input).toEqual(["text", "image"]);
  });

  it("gives a text-only declaration the image input when real requests showed the model takes them", () => {
    learnWhatRequestsShowed(true);
    const resolved = resolveEffectiveRuntimeModel({
      cfg: undefined,
      provider: "zai",
      modelId: TEXT_ONLY_MODEL.id,
      runtimeModel: TEXT_ONLY_MODEL,
    });
    expect(resolved.effectiveModel.input).toEqual(["text", "image"]);
    expect(TEXT_ONLY_MODEL.input).toEqual(["text"]);
  });

  it("takes the image input models.dev records when the declaration is text-only", () => {
    const resolved = resolveEffectiveRuntimeModel({
      cfg: undefined,
      provider: "zai",
      modelId: TEXT_ONLY_MODEL.id,
      runtimeModel: TEXT_ONLY_MODEL,
      modelsDevInput: ["text", "image"],
    });
    expect(resolved.effectiveModel.input).toEqual(["text", "image"]);
    // Still the same object while nothing changes the answer.
    expect(
      resolveEffectiveRuntimeModel({
        cfg: undefined,
        provider: "zai",
        modelId: TEXT_ONLY_MODEL.id,
        runtimeModel: TEXT_ONLY_MODEL,
        modelsDevInput: ["text"],
      }).effectiveModel,
    ).toBe(TEXT_ONLY_MODEL);
  });

  it("ranks what real requests showed above models.dev", () => {
    learnWhatRequestsShowed(false);
    const resolved = resolveEffectiveRuntimeModel({
      cfg: undefined,
      provider: "zai",
      modelId: TEXT_ONLY_MODEL.id,
      runtimeModel: { ...TEXT_ONLY_MODEL, input: ["text", "image"] } as ProviderRuntimeModel,
      modelsDevInput: ["text", "image"],
    });
    expect(resolved.effectiveModel.input).toEqual(["text"]);
  });

  it("keeps the rollback switch above everything", () => {
    learnWhatRequestsShowed(true);
    const resolved = resolveEffectiveRuntimeModel({
      cfg: configWith({ nativeVision: false }),
      provider: "zai",
      modelId: TEXT_ONLY_MODEL.id,
      runtimeModel: TEXT_ONLY_MODEL,
      modelsDevInput: ["text", "image"],
    });
    expect(resolved.effectiveModel).toBe(TEXT_ONLY_MODEL);
    expect(resolved.effectiveModel.input).toEqual(["text"]);
  });

  it("leaves the declared route alone with visionDiscovery switched off", () => {
    recorded = true;
    recordVisionCapability({
      provider: "zai",
      modelId: VISION_MODEL.id,
      supportsImage: false,
      reason: "test",
    });
    const cfg = configWith({ visionDiscovery: false });
    const rejectedButDeclared = resolveEffectiveRuntimeModel({
      cfg,
      provider: "zai",
      modelId: VISION_MODEL.id,
      runtimeModel: VISION_MODEL,
    });
    expect(rejectedButDeclared.effectiveModel).toBe(VISION_MODEL);
    expect(rejectedButDeclared.effectiveModel.input).toEqual(["text", "image"]);

    const declaredTextOnly = resolveEffectiveRuntimeModel({
      cfg,
      provider: "zai",
      modelId: TEXT_ONLY_MODEL.id,
      runtimeModel: TEXT_ONLY_MODEL,
      modelsDevInput: ["text", "image"],
    });
    expect(declaredTextOnly.effectiveModel.input).toEqual(["text"]);
  });
});

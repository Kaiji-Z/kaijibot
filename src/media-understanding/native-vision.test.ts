import { describe, expect, it } from "vitest";
import type { KaijiBotConfig } from "../config/config.js";
import { resolveNativeVisionEnabled, resolveNativeVisionModel } from "./native-vision.js";

const VISION_MODEL = { id: "glm-5.3-flash", input: ["text", "image"] as const };

function configWith(nativeVision: boolean | undefined): KaijiBotConfig {
  return nativeVision === undefined ? {} : { agents: { defaults: { nativeVision } } };
}

describe("native vision switch", () => {
  it("is on by default and only turns off when configured as false", () => {
    expect(resolveNativeVisionEnabled(undefined)).toBe(true);
    expect(resolveNativeVisionEnabled({})).toBe(true);
    expect(resolveNativeVisionEnabled({ agents: { defaults: {} } })).toBe(true);
    expect(resolveNativeVisionEnabled(configWith(true))).toBe(true);
    expect(resolveNativeVisionEnabled(configWith(false))).toBe(false);
  });

  it("leaves the model untouched while native vision is on", () => {
    const model = { ...VISION_MODEL };
    expect(resolveNativeVisionModel(model, undefined)).toBe(model);
    expect(resolveNativeVisionModel(model, configWith(true))).toBe(model);
  });

  it("hides the image input from a vision-capable model when native vision is off", () => {
    const adjusted = resolveNativeVisionModel(VISION_MODEL, configWith(false));
    expect(adjusted.input).toEqual(["text"]);
    // The original object is not mutated.
    expect(VISION_MODEL.input).toEqual(["text", "image"]);
    // A text-only model loses nothing.
    const textOnly = resolveNativeVisionModel(
      { id: "glm-5.3", input: ["text"] },
      configWith(false),
    );
    expect(textOnly).toEqual({ id: "glm-5.3", input: ["text"] });
    // A model whose input list is undefined is handed back as is, without gaining a key.
    const undefinedInput = { id: "bare", input: undefined };
    expect(resolveNativeVisionModel(undefinedInput, configWith(false))).toBe(undefinedInput);
  });
});

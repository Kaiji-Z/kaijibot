import type { KaijiBotConfig } from "../config/config.js";
import { resolveEffectiveVisionCapability } from "./vision-capability.js";

/**
 * Whether the session model may receive images as native image blocks.
 *
 * On by default: a model whose catalog `input` includes "image" sees every
 * inbound image itself. `agents.defaults.nativeVision: false` keeps even a
 * vision-capable model on the described-image route — images are saved and
 * referenced by path, and the `image` tool has the image model describe them.
 */
export function resolveNativeVisionEnabled(cfg: KaijiBotConfig | undefined): boolean {
  return cfg?.agents?.defaults?.nativeVision !== false;
}

/**
 * The model as the image paths should see it: combines the `nativeVision`
 * rollback switch, the runtime vision capability cache, the model's declared
 * `input`, and optional models.dev metadata so every downstream `input` check
 * agrees on whether the model should receive native image blocks.
 */
export function resolveNativeVisionModel<
  T extends { input?: readonly string[]; provider?: string; id?: string },
>(
  model: T,
  cfg: KaijiBotConfig | undefined,
  options?: {
    provider?: string;
    modelId?: string;
    modelsDevInput?: readonly string[];
  },
): T {
  const provider = options?.provider ?? model.provider;
  const modelId = options?.modelId ?? model.id;
  const supportsImage = resolveEffectiveVisionCapability({
    provider,
    modelId,
    declaredInput: model.input,
    modelsDevInput: options?.modelsDevInput,
    cfg,
  });
  const currentlyHasImage = model.input?.includes("image") ?? false;
  if (supportsImage === currentlyHasImage) {
    return model;
  }
  if (supportsImage) {
    const baseInput = model.input ? [...model.input] : ["text"];
    return { ...model, input: [...baseInput, "image"] };
  }
  if (model.input === undefined) {
    return model;
  }
  return { ...model, input: model.input.filter((item) => item !== "image") };
}

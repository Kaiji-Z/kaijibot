import type { KaijiBotConfig } from "../config/config.js";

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
 * The model as the image paths should see it: unchanged while native vision is
 * on, and without the "image" input while it is off, so that every `input`
 * check downstream takes the described-image route.
 */
export function resolveNativeVisionModel<T extends { input?: readonly string[] }>(
  model: T,
  cfg: KaijiBotConfig | undefined,
): T {
  if (resolveNativeVisionEnabled(cfg) || model.input === undefined) {
    return model;
  }
  return { ...model, input: model.input.filter((item) => item !== "image") };
}

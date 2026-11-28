/**
 * Which loop runs an agent turn: pi's agent loop (the default) or KaijiBot's
 * own (`agents.defaults.nativeLoop: true`).
 */

import type { KaijiBotConfig } from "../config/types.js";

export type LoopEngine = "pi" | "native";

/** `native` only when the flag is explicitly true; anything else keeps pi. */
export function resolveLoopEngine(config: Pick<KaijiBotConfig, "agents"> | undefined): LoopEngine {
  return config?.agents?.defaults?.nativeLoop === true ? "native" : "pi";
}

/**
 * Which loop runs an agent turn: KaijiBot's own (`src/agent-engine/`, the
 * default) or pi's agent loop (`agents.defaults.nativeLoop: false`). pi's loop
 * is on its way out; the flag stays until the pi path is removed.
 */

import type { KaijiBotConfig } from "../config/types.js";

export type LoopEngine = "pi" | "native";

/** `pi` only when the flag is explicitly false; anything else runs KaijiBot's own loop. */
export function resolveLoopEngine(config: Pick<KaijiBotConfig, "agents"> | undefined): LoopEngine {
  return config?.agents?.defaults?.nativeLoop === false ? "pi" : "native";
}

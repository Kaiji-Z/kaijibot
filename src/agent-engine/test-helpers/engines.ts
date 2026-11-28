import type { EngineKind } from "./run-scenario.js";

/** Engines the parity suite runs when `KAIJIBOT_PARITY_ENGINES` is unset. */
export const DEFAULT_PARITY_ENGINES: readonly EngineKind[] = ["pi", "native"];

/**
 * Engines under test, from `KAIJIBOT_PARITY_ENGINES` (comma-separated `pi` and
 * `native`); both when unset. Unknown names are dropped.
 */
export function parityEngines(): EngineKind[] {
  const raw = process.env.KAIJIBOT_PARITY_ENGINES;
  const names = (raw === undefined || raw.trim() === "" ? DEFAULT_PARITY_ENGINES.join(",") : raw)
    .split(",")
    .map((name) => name.trim());
  return names.filter((value): value is EngineKind => value === "pi" || value === "native");
}

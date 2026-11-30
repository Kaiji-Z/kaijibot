/**
 * Deterministic pseudo-random numbers for A/B fixtures. The same seed yields
 * byte-identical inputs for both engines; nothing here is crypto.
 */

export type Rnd = () => number;

/** mulberry32 */
export function createRnd(seed: number): Rnd {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Inclusive on both ends. */
export function intBetween(rnd: Rnd, min: number, max: number): number {
  return min + Math.floor(rnd() * (max - min + 1));
}

export function pick<T>(rnd: Rnd, items: readonly T[]): T {
  const chosen = items[intBetween(rnd, 0, items.length - 1)];
  if (chosen === undefined) {
    throw new Error("pick() from an empty list");
  }
  return chosen;
}

export function shuffle<T>(rnd: Rnd, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = intBetween(rnd, 0, i);
    const swapped = out[j];
    out[j] = out[i];
    out[i] = swapped;
  }
  return out;
}

export function range(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

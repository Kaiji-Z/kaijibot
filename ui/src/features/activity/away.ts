import { getSafeLocalStorage } from "../../local-storage.ts";

// 「你不在的这段时间」 (D3, .goal/SPEC-needs-you-activity.md §3): back after more than half an
// hour away from the 动态 page, one line says what was done since. The moment the page was last
// seen is kept in localStorage — written when the page is left (hidden or unmounted) — and read
// once when it is opened again. Pure over a Storage-like, so the tests hand one in.

/** Under this, the visit reads as the same one; no line. */
export const AWAY_MIN_MS = 30 * 60_000;

export const SEEN_KEY = "kaijibot.activity.seenAt";

export type Away = { since: number; awayMs: number };

type SeenStorage = Pick<Storage, "getItem" | "setItem">;

export function readAway(storage: SeenStorage | null, now: number): Away | null {
  const raw = storage?.getItem(SEEN_KEY);
  const since = raw ? Number(raw) : Number.NaN;
  if (!Number.isFinite(since) || since <= 0) {
    return null;
  }
  // A clock that went backwards is no absence.
  const awayMs = now - since;
  return awayMs >= AWAY_MIN_MS ? { since, awayMs } : null;
}

export function markSeen(storage: SeenStorage | null, now: number): void {
  try {
    storage?.setItem(SEEN_KEY, String(now));
  } catch {
    // A blocked or full storage costs the line, nothing else.
  }
}

export const activityStorage = (): SeenStorage | null => getSafeLocalStorage();

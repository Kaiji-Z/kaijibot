import { describe, expect, it } from "vitest";
import { AWAY_MIN_MS, markSeen, readAway, SEEN_KEY } from "./away.ts";

// 「你不在的这段时间」 (D3, .goal/SPEC-needs-you-activity.md §3): the moment the page was last
// seen, and how long an absence has to be before the line is worth saying.

function fakeStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
  };
}

const H = 3_600_000;

describe("readAway / markSeen", () => {
  it("an absence over half an hour is read back with its length; under it is the same visit", () => {
    const storage = fakeStorage();
    const now = 1_800_000_000_000;
    markSeen(storage, now - 9 * H);
    expect(readAway(storage, now)).toEqual({ since: now - 9 * H, awayMs: 9 * H });
    markSeen(storage, now - AWAY_MIN_MS);
    expect(readAway(storage, now)?.awayMs).toBe(AWAY_MIN_MS);
    markSeen(storage, now - AWAY_MIN_MS + 1);
    expect(readAway(storage, now)).toBeNull();
  });

  it("a first visit, a broken value, a missing storage or a clock that went backwards says nothing", () => {
    const now = 1_800_000_000_000;
    expect(readAway(fakeStorage(), now)).toBeNull();
    expect(readAway(null, now)).toBeNull();
    const broken = fakeStorage();
    broken.setItem(SEEN_KEY, "yesterday");
    expect(readAway(broken, now)).toBeNull();
    // The moment is in the future (a clock that was set back): no absence.
    markSeen(broken, now + H);
    expect(readAway(broken, now)).toBeNull();
    // A storage that throws on write costs the line and nothing else.
    expect(() =>
      markSeen(
        {
          getItem: () => null,
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
        },
        now,
      ),
    ).not.toThrow();
  });
});

/**
 * Golden-set accuracy gate for the thinking-tier router (goal criterion 3):
 * exact three-tier hit rate ≥ 85%, two-tier deviation ≤ 3%, deterministic,
 * 1000 runs p95 < 20 ms, zero LLM calls on the routing path.
 *
 * The golden labels were produced by an isolated-context judge from the frozen
 * definitions (docs/auto-thinking-levels.md §3.6) BEFORE this router existed;
 * see test/eval/thinking-levels.golden.json header.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { routeThinkingTier } from "./router.js";
import type { ThinkingTier } from "./tiers.js";

interface GoldenItem {
  id: string;
  text: string;
  label: ThinkingTier;
  prevTurn?: { prevTier: string; prevDesc: string };
  adversarial?: boolean;
}

const goldenPath = join(process.cwd(), "test", "eval", "thinking-levels.golden.json");
const golden = JSON.parse(readFileSync(goldenPath, "utf8")) as { items: GoldenItem[] };

const LABEL_ORDER: ThinkingTier[] = ["low", "medium", "high"];

function distance(a: ThinkingTier, b: ThinkingTier): number {
  return Math.abs(LABEL_ORDER.indexOf(a) - LABEL_ORDER.indexOf(b));
}

describe("thinking-tier router vs frozen golden set", () => {
  const items = golden.items;
  it("has the frozen shape: ≥90 items, ≥30 per tier, ≥30 adversarial", () => {
    expect(items.length).toBeGreaterThanOrEqual(90);
    for (const tier of LABEL_ORDER) {
      expect(items.filter((item) => item.label === tier).length).toBeGreaterThanOrEqual(30);
    }
    expect(items.filter((item) => item.adversarial).length).toBeGreaterThanOrEqual(30);
  });

  const decisions = items.map((item) => ({
    item,
    decision: routeThinkingTier({
      text: item.text,
      prevTurnTier: (item.prevTurn?.prevTier as ThinkingTier | undefined) ?? undefined,
    }),
  }));

  it("hits the exact tier on ≥85% of the golden set", () => {
    const exact = decisions.filter((d) => d.decision.tier === d.item.label).length;
    const rate = exact / items.length;
    expect(rate).toBeGreaterThanOrEqual(0.85);
  });

  it("deviates by two tiers on ≤3% of the golden set", () => {
    const far = decisions.filter((d) => distance(d.decision.tier, d.item.label) >= 2).length;
    expect(far / items.length).toBeLessThanOrEqual(0.03);
  });

  it("routes the same input to the same tier (deterministic)", () => {
    const sample = items.slice(0, 40);
    for (const item of sample) {
      const first = routeThinkingTier({ text: item.text });
      const second = routeThinkingTier({ text: item.text });
      expect(second.tier).toBe(first.tier);
      expect(second.signals).toEqual(first.signals);
    }
  });

  it("stays under the 20 ms p95 budget over 1000 runs (no LLM on the path)", () => {
    const timings: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const item = items[i % items.length];
      const started = process.hrtime.bigint();
      routeThinkingTier({ text: item.text, prevTurnTier: "medium" });
      timings.push(Number(process.hrtime.bigint() - started) / 1e6);
    }
    timings.sort((a, b) => a - b);
    const p95 = timings[Math.floor(timings.length * 0.95)];
    expect(p95).toBeLessThan(20);
  });
});

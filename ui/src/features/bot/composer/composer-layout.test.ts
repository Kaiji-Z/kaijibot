import path from "node:path";
import { describe, expect, it } from "vitest";
import { styleOf, stylesheetRules } from "../../../test-fixtures/css-rules.ts";

// The composer's picker rows, read off the stylesheet the way the 系统 page's are
// (system-layout.test.ts): a chip's label never wraps, and the chip itself never shrinks —
// text left in a shrinkable flex item breaks one character per line on a narrow phone
// (AGENTS.md, Control UI short labels). jsdom lays nothing out; the look at it is the lab's
// (320–480 px, both languages, .goal/evidence/model-picker-vendor/).

const rules = stylesheetRules(path.join(import.meta.dirname, "../../../styles/index.css"));
const style = (selector: string) => styleOf(rules, selector);

describe("the model picker's rows", () => {
  it("the agent row and the provider row scroll sideways and never wrap", () => {
    for (const selector of [".composer__agents", ".composer__providers"]) {
      expect(style(selector).display, selector).toBe("flex");
      expect(style(selector)["flex"], selector).toBe("none");
      expect(style(selector)["overflow-x"], selector).toBe("auto");
    }
  });

  it("a chip keeps its size and its words, on either row and under a vendor that cannot be read", () => {
    expect(style(".composer__provider")["flex"]).toBe("none");
    expect(style(".filter-chip")["white-space"]).toBe("nowrap");
    expect(style(".composer__picker-note .filter-chip")["margin"]).toBe("6px 6px 0 0");
  });
});

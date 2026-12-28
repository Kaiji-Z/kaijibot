import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A table in a reply on a narrow phone (chat-parity C6, 2026-12-28): the table is its own
// scroll box — it scrolls sideways in the reply, the page does not — and its columns keep a
// reader's width, so a header or a cell is never set one character a line (320 px, recorded:
// 「安排」 on two lines, 「放风筝」 on three). The layout is the browser's to do; what a test can
// hold still is the stylesheet that asks for it.

type Rule = { selectors: string[]; declarations: Record<string, string> };

function rulesOf(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Rule[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of text.matchAll(pattern)) {
    const declarations: Record<string, string> = {};
    for (const entry of (match[2] ?? "").split(";")) {
      const colon = entry.indexOf(":");
      if (colon > 0) {
        declarations[entry.slice(0, colon).trim()] = entry.slice(colon + 1).trim();
      }
    }
    rules.push({
      selectors: (match[1] ?? "")
        .split(",")
        .map((selector) => selector.trim())
        .filter(Boolean),
      declarations,
    });
  }
  return rules;
}

const rules = rulesOf(readFileSync(path.join(import.meta.dirname, "../styles/design.css"), "utf8"));

/** What applies to exactly `selector`: the declarations of every rule that lists it alone or with others. */
function style(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of rules) {
    if (rule.selectors.includes(selector)) {
      Object.assign(out, rule.declarations);
    }
  }
  return out;
}

describe("a reply's table on a narrow phone", () => {
  it("is its own scroll box: sideways in the reply, never the page", () => {
    const table = style(".bubble__markdown table");
    expect(table.display).toBe("block");
    expect(table["overflow-x"]).toBe("auto");
    expect(table["max-width"]).toBe("100%");
  });

  it("keeps every column a reader's wide, and the headings on one line", () => {
    // Eight characters: six Chinese ones a line at least once the padding is out. Measured in
    // a real 320 px browser: six left 「备注」 two and three characters a line.
    expect(style(".bubble__markdown td")["min-width"]).toBe("8em");
    expect(style(".bubble__markdown th")["min-width"]).toBe("8em");
    expect(style(".bubble__markdown th")["white-space"]).toBe("nowrap");
  });
});

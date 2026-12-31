import { readFileSync } from "node:fs";
import { expect } from "vitest";

// The stylesheet reader behind the layout contracts (app/topbar-layout.test.ts,
// features/system/system-layout.test.ts). jsdom lays nothing out, so what must hold on a narrow
// screen is pinned on the stylesheet text: every rule with the at-rule it sits in.

export type CssRule = { context: string; selector: string; body: string };

/** Every rule of a stylesheet, each with the at-rule it sits in (`""` at the top level). */
export function parseRules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@import[^;]*;/g, "");
  const rules: CssRule[] = [];
  const walk = (context: string, start: number, end: number): number => {
    let index = start;
    for (;;) {
      const open = text.indexOf("{", index);
      // Past the parent's closing brace, so the caller does not read it as part of a selector.
      if (open < 0 || open >= end) {
        return end + 1;
      }
      const prelude = text.slice(index, open).trim().replace(/\s+/g, " ");
      let depth = 1;
      let cursor = open + 1;
      while (cursor < end && depth > 0) {
        const char = text[cursor];
        if (char === "{") {
          depth += 1;
        } else if (char === "}") {
          depth -= 1;
        }
        cursor += 1;
      }
      const body = text.slice(open + 1, cursor - 1);
      if (/^@(media|container|supports|layer)\b/.test(prelude)) {
        index = walk(prelude, open + 1, cursor - 1);
      } else {
        rules.push({ context, selector: prelude, body });
        index = cursor;
      }
    }
  };
  walk("", 0, text.length);
  return rules;
}

export function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of body.split(";")) {
    const colon = entry.indexOf(":");
    if (colon > 0) {
      out[entry.slice(0, colon).trim()] = entry
        .slice(colon + 1)
        .trim()
        .replace(/\s+/g, " ");
    }
  }
  return out;
}

export const selectorsOf = (rule: CssRule): string[] =>
  rule.selector.split(",").map((selector) => selector.trim());

/** A stylesheet's rules — `index.css` when no path is given. */
export function stylesheetRules(file: string): CssRule[] {
  return parseRules(readFileSync(file, "utf8"));
}

/**
 * What applies to `selector` in an at-rule (`""` at the top level): the declarations of every
 * rule that names it — its own, and those of the groups it is part of — later ones winning.
 */
export function styleOf(rules: CssRule[], selector: string, context = ""): Record<string, string> {
  const found = rules.filter(
    (rule) => rule.context === context && selectorsOf(rule).includes(selector),
  );
  expect(found.length, `${context ? `${context} ` : ""}{ ${selector} }`).toBeGreaterThan(0);
  return Object.assign({}, ...found.map((rule) => declarations(rule.body)));
}

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The caret of a streaming reply (2026-12-27). While the reply streams its last block is
// "open": a caret closes the text, so the reader sees that it is still being written. The caret
// was drawn inside a paragraph, a list item, a heading and a quote only — a table or a fence
// being written had none, and read as finished. jsdom lays nothing out, so the contract is
// pinned on the stylesheet text (the way app/topbar-layout.test.ts does).

const css = readFileSync(
  path.join(import.meta.dirname, "../../../styles/index.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");

/** Every top-level rule that blinks the caret. */
const caretRules = () =>
  [...css.matchAll(/([^{}@][^{}]*)\{([^{}]*caret-blink[^{}]*)\}/g)].map(
    (match) => ({ selector: match[1]!.replace(/\s+/g, " ").trim(), body: match[2]! }) as const,
  );

/** The selectors of a rule, one by one: a comma inside `:is(a, b)` is not a separator. */
function selectorsOf(rule: { selector: string }): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of rule.selector) {
    if (ch === "(") {
      depth += 1;
    }
    if (ch === ")") {
      depth -= 1;
    }
    if (ch === "," && depth === 0) {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) {
    out.push(current);
  }
  return out;
}

/** The blocks whose own text the caret closes: everything but a list (its last item does). */
const LEAF = ":is(p, h1, h2, h3, h4, blockquote)";
/** The blocks that take care of themselves — the rest get the caret on the block. */
const BLOCKS = ":is(p, ul, ol, h1, h2, h3, h4, blockquote)";

describe("the caret of a streaming reply", () => {
  it("closes a paragraph, a heading or a quote inside the last block", () => {
    const inline = caretRules().filter((rule) => rule.body.includes("display: inline-block"));
    expect(inline.some((rule) => rule.selector.includes(".md-block:last-child"))).toBe(true);
    expect(inline.some((rule) => rule.selector.includes(`> ${LEAF}:last-child::after`))).toBe(true);
  });

  it("a list being written has one caret, in the item that ends it", () => {
    // An inline caret on the list itself lands on a line under the last item (a list is a
    // block: its ::after is a line of its own). Seen in the browser 2026-12-27 — two carets.
    const inline = caretRules().filter((rule) => rule.body.includes("display: inline-block"));
    const selectors = inline.flatMap((rule) => selectorsOf(rule));
    // The item is a direct child (`) > li`) of one of the lists named before it — never a bare
    // descendant of the list, which would be any last item below it (an inner list inside an
    // EARLIER item ended with a caret; browser 2026-12-27). Tight (bare words) or loose (a
    // paragraph inside the item). Nothing else below a list carries a caret.
    const ITEM = /\) > li:last-child(?: > p:last-child|:not\(:has\(:is\(p, ul, ol\)\)\))::after$/;
    const onItems = selectors.filter((selector) => /li:last-child/.test(selector));
    expect(onItems.length).toBeGreaterThan(0);
    for (const selector of onItems) {
      expect(selector).toMatch(ITEM);
      // The lists it may belong to: the chain of last items, a nested list two levels down.
      expect(selector).toContain("li:last-child > :is(ul, ol) li:last-child > :is(ul, ol)");
      // …and the list itself is named all the way from the reply, at both depths.
      expect(selector).toContain(".bubble__markdown > .md-block:last-child > :is(ul, ol)");
      expect(selector).toContain(".bubble__markdown > :is(ul, ol):last-child");
    }
    const tight = onItems.filter((selector) =>
      selector.endsWith(":not(:has(:is(p, ul, ol)))::after"),
    );
    const loose = onItems.filter((selector) =>
      selector.endsWith("> li:last-child > p:last-child::after"),
    );
    expect(tight).toHaveLength(1);
    expect(loose).toHaveLength(1);
    // No caret on a list element itself.
    const onLists = selectors.filter((selector) =>
      /:is\(ul, ol\)(?::last-child)?::after$/.test(selector),
    );
    expect(onLists).toEqual([]);
  });

  it("stands on its own line after any other last block — a table, a fence, a rule", () => {
    // `:not(:has(...))` names the blocks that care for themselves; everything else gets the
    // caret on the block.
    const own = caretRules().find((rule) =>
      rule.selector.includes(".md-block:last-child:not(:has("),
    );
    expect(own?.selector).toContain(`:not(:has(> ${BLOCKS}))::after`);
    expect(own?.body).toContain("display: block");
  });

  it("does not blink when the reader asked for less motion", () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.bubble--streaming \.bubble__markdown ::after\s*\{[^}]*animation:\s*none/,
    );
  });
});

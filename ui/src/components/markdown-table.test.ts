import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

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

afterEach(() => cleanup());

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

// The follow-up (2026-12-29): the box says which way more of the table lies. A phone shows no
// scrollbar, so a table wider than the reply looked cut off with nothing to say it scrolls.
describe("the table's box says where it is scrolled", () => {
  const TABLE = "| 项目 | 价格 | 备注 |\n| --- | --- | --- |\n| 茶 | 12 | 好 |\n";

  it("every table the renderer emits sits in its own box", async () => {
    const { renderMarkdownBlockHtml, splitMarkdownBlocks, toSanitizedMarkdownHtml } =
      await import("../gateway/markdown.ts");
    const boxed = /<div class="md-table"><table>[\s\S]*<\/table><\/div>/;
    expect(toSanitizedMarkdownHtml(`看这个：\n\n${TABLE}`)).toMatch(boxed);
    const block = splitMarkdownBlocks(TABLE).blocks[0];
    expect(block && renderMarkdownBlockHtml(block)).toMatch(boxed);
  });

  it("the box draws a shadow inside an edge that still has table beyond it, and none when it fits", () => {
    expect(style(".bubble__markdown .md-table").position).toBe("relative");
    const right = style('.bubble__markdown .md-table[data-scroll="start"]::after');
    expect(right["box-shadow"]).toMatch(/^inset -/);
    expect(right.opacity).toBe("1");
    const left = style('.bubble__markdown .md-table[data-scroll="middle"]::before');
    expect(left["box-shadow"]).toMatch(/^inset \d/);
    const both = style('.bubble__markdown .md-table[data-scroll="middle"]::after');
    expect(both["box-shadow"]).toBe(right["box-shadow"]);
    // At the end the table continues to the left (seen in a browser, 2026-12-29: nothing said
    // so); when the whole table fits, no edge is marked.
    const endLeft = style('.bubble__markdown .md-table[data-scroll="end"]::before');
    expect(endLeft["box-shadow"]).toMatch(/^inset \d/);
    expect(endLeft.opacity).toBe("1");
    expect(
      style('.bubble__markdown .md-table[data-scroll="end"]::after')["box-shadow"],
    ).toBeUndefined();
    expect(
      style('.bubble__markdown .md-table[data-scroll="fit"]::after')["box-shadow"],
    ).toBeUndefined();
    // The shadow never takes a touch meant for the table.
    expect(style(".bubble__markdown .md-table::after")["pointer-events"]).toBe("none");
  });

  it("the page marks the box as the reader scrolls: start, middle, end, or a table that fits", async () => {
    const { createElement } = await import("react");
    const { MarkdownView } = await import("./MarkdownView.tsx");
    const view = render(createElement(MarkdownView, { text: TABLE }));
    const table = view.container.querySelector("table")!;
    const box = view.container.querySelector<HTMLElement>(".md-table")!;
    // The browser's figures, which jsdom leaves at zero: a table twice as wide as its box.
    const metrics = { scrollWidth: 600, clientWidth: 300, scrollLeft: 0 };
    for (const name of Object.keys(metrics)) {
      Object.defineProperty(table, name, {
        configurable: true,
        get: () => metrics[name as keyof typeof metrics],
      });
    }
    // The box was marked on the page's own figures (all zero here: a table that fits). The
    // table's scroll is what asks for it again — in a browser its ResizeObserver does the same
    // when the box changes size.
    fireEvent.scroll(table);
    expect(box.dataset.scroll).toBe("start");
    for (const [scrollLeft, expected] of [
      [150, "middle"],
      [300, "end"],
      [0, "start"],
    ] as const) {
      metrics.scrollLeft = scrollLeft;
      fireEvent.scroll(table);
      expect(box.dataset.scroll).toBe(expected);
    }
    metrics.scrollWidth = 280;
    fireEvent.scroll(table);
    expect(box.dataset.scroll).toBe("fit");
    view.unmount();
  });
});

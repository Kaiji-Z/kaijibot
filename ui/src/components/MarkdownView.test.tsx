import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  markdownFeatures,
  MARKDOWN_CHAR_LIMIT,
  MARKDOWN_PARSE_LIMIT,
  renderMarkdownBlockHtml,
  splitReply,
  toSanitizedMarkdownHtml,
} from "../gateway/markdown.ts";
import { i18n } from "../i18n/index.ts";
import { MarkdownView } from "./MarkdownView.tsx";

// What a bot says, on the page (2026-12-27). A reply is typeset a block at a time: while it
// streams, the blocks that are done keep their nodes — a fold the reader opened stays open, a
// word selected stays selected — and only the last block is written again. Before, every frame
// of the stream replaced the whole bubble.

beforeEach(async () => {
  await i18n.setLocale("zh-CN");
});

afterEach(() => cleanup());

const PARAS = '看完了。\n\n**结论**：配置没问题。\n\n```json\n{"port": 18789}\n```\n';

const blocksOf = (container: HTMLElement) => [...container.querySelectorAll(".md-block")];

describe("MarkdownView", () => {
  it("a reply on the page reads as one text, block for block", () => {
    const { container } = render(<MarkdownView text={PARAS} className="bubble__markdown" />);
    const root = container.firstElementChild;
    expect(root?.className).toBe("bubble__markdown");
    expect(blocksOf(container).map((block) => block.innerHTML)).toEqual(
      splitReply(PARAS).blocks.map((block) => renderMarkdownBlockHtml(block)),
    );
  });

  it("nothing in, nothing out", () => {
    const { container } = render(<MarkdownView text="" />);
    expect(container.textContent).toBe("");
    expect(container.querySelectorAll(".md-block")).toHaveLength(0);
  });

  it("while a reply streams, the blocks that are done are not written again", () => {
    const first = '第一段。\n\n```json\n{"port": 18789}\n```\n\n第二段 **重';
    const { container, rerender } = render(<MarkdownView text={first} live />);
    expect(blocksOf(container)).toHaveLength(3);
    // The reader folded the JSON block and left a mark on a paragraph of their own.
    const paragraph = blocksOf(container)[0]!;
    paragraph.setAttribute("data-mark", "kept");
    const json = blocksOf(container)[1]!;
    expect(json.querySelector("details")?.open).toBe(true);
    json.querySelector("details")!.open = false;

    rerender(
      <MarkdownView
        text={'第一段。\n\n```json\n{"port": 18789}\n```\n\n第二段 **重点**。\n\n```ts\nconst a'}
        live
      />,
    );
    const after = blocksOf(container);
    expect(after).toHaveLength(4);
    expect(after[0]).toBe(paragraph);
    expect(paragraph.hasAttribute("data-mark")).toBe(true);
    expect(after[1]).toBe(json);
    expect(json.querySelector("details")?.open).toBe(false);
    expect(after[3]?.innerHTML).toContain('<span class="tok-k">const</span>');
  });

  it("the mark the stream stopped in shows closed while it streams, and as written once it is done", () => {
    const { container, rerender } = render(<MarkdownView text={"先说一句**重"} live />);
    expect(container.innerHTML).toContain("<strong>重</strong>");
    rerender(<MarkdownView text={"先说一句**重点"} live />);
    expect(container.innerHTML).toContain("<strong>重点</strong>");
    expect(container.textContent).not.toContain("**");
    // A reply that ended there is the model's own text, asterisks and all.
    rerender(<MarkdownView text={"先说一句**重点"} />);
    expect(container.textContent).toContain("**重点");
  });

  it("a tail inside a code block, or one a blank line closed, is left as it is", () => {
    const code = render(<MarkdownView text={"说明。\n\n```\na ** b\n"} live />).container;
    expect(code.textContent).toContain("a ** b");
    const closed = render(<MarkdownView text={"路径 src/**\n\n"} live />).container;
    expect(closed.textContent).toContain("src/**");
  });

  it("a long reply typesets its first blocks; the rest is text until the reader asks for it", () => {
    const long = `${PARAS}\n${"后面的话。\n\n".repeat(MARKDOWN_PARSE_LIMIT / 5 + 200)}`;
    const { container } = render(<MarkdownView text={long} />);
    const typeset = blocksOf(container).length;
    expect(typeset).toBeGreaterThan(3);
    expect(container.querySelector(".markdown-plain-text-fallback")?.textContent).toContain(
      "后面的话",
    );
    expect(screen.getByTestId("markdown-long-tail").textContent).toContain("按原文显示");

    fireEvent.click(screen.getByTestId("markdown-format-rest"));
    expect(screen.queryByTestId("markdown-long-tail")).toBeNull();
    expect(container.querySelector(".markdown-plain-text-fallback")).toBeNull();
    expect(blocksOf(container).length).toBeGreaterThan(typeset);
  });

  it("a reply past the character limit is cut, and says by how much", () => {
    render(<MarkdownView text={"x".repeat(MARKDOWN_CHAR_LIMIT + 500)} />);
    expect(screen.getByTestId("markdown-truncated").textContent).toContain(
      String(MARKDOWN_CHAR_LIMIT + 500),
    );
  });

  it("the switch off is one block of the whole text, as before", () => {
    const before = markdownFeatures.blocks;
    markdownFeatures.blocks = false;
    try {
      const { container } = render(<MarkdownView text={PARAS} />);
      expect(container.innerHTML).toBe(
        `<div class="bubble__markdown">${toSanitizedMarkdownHtml(PARAS)}</div>`,
      );
      expect(container.querySelectorAll(".md-block")).toHaveLength(0);
    } finally {
      markdownFeatures.blocks = before;
    }
  });
});

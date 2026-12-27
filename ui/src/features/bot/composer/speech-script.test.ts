import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { speechScriptFeatures, speechScriptOf } from "./speech-script.ts";

// What a reply says aloud (2026-12-27). 朗读 used to hand the voice the reply as written minus
// its fenced code: it read the hashes of a heading, the stars of bold, the dashes of a list, the
// bars of a table, and a link's address after its words.

const REPLY = [
  "## 今天的安排",
  "",
  "**先**看 *这里*，`pnpm kaijibot` 就行。~~旧的~~新的。",
  "",
  "- 第一项",
  "- [x] 做完的",
  "- [ ] 没做的",
  "",
  "1. 步骤一",
  "2. 步骤二",
  "",
  "> 引用的一句话",
  "> 第二行",
  "",
  "[文档](https://example.com/a) 和 ![图示](https://example.com/a.png)",
  "",
  "---",
  "",
  "| 项目 | 之前 | 现在 |",
  "| --- | --- | --- |",
  "| 光标 | 没有 | 有 |",
].join("\n");

beforeEach(async () => {
  await i18n.setLocale("zh-CN");
});

afterEach(() => {
  speechScriptFeatures.tidy = true;
});

describe("speechScriptOf", () => {
  it("says a reply's words, not its marks: one block a line, a table a row at a time", () => {
    expect(speechScriptOf(REPLY)).toBe(
      [
        "今天的安排",
        "",
        "先看 这里，pnpm kaijibot 就行。旧的新的。",
        "",
        "第一项",
        "做完的",
        "没做的",
        "",
        "1. 步骤一",
        "2. 步骤二",
        "",
        "引用的一句话",
        "第二行",
        "",
        "文档 和 图示",
        "",
        "项目，之前，现在",
        "光标，没有，有",
      ].join("\n"),
    );
  });

  it("a table's cells are read with the page's language between them", async () => {
    await i18n.setLocale("en");
    expect(speechScriptOf("| Item | Before |\n| --- | --- |\n| Caret | none |")).toBe(
      "Item, Before\nCaret, none",
    );
  });

  it("code is not read: a fence closed, or one still being written", () => {
    expect(speechScriptOf("先这样：\n\n```ts\nconst a = 1;\n```\n\n再那样。")).toBe(
      "先这样：\n\n再那样。",
    );
    // The reply was cut mid-fence (or is still streaming): what follows is code too.
    expect(speechScriptOf('说明。\n\n```json\n{"a": 1')).toBe("说明。");
    expect(speechScriptOf("```code only```")).toBe("");
    expect(speechScriptOf("```\ncode only")).toBe("");
  });

  it("a word in backticks is read, without the backticks", () => {
    expect(speechScriptOf("运行 `pnpm kaijibot --help` 看看，``a ` b`` 也行。")).toBe(
      "运行 pnpm kaijibot --help 看看，a ` b 也行。",
    );
  });

  it("markup a reply may carry: a line break is a line, tags are not read, scripts not at all", () => {
    expect(speechScriptOf('第一行<br>第二行 <b>粗体</b> <span class="x">说了</span>')).toBe(
      "第一行\n第二行 粗体 说了",
    );
    expect(speechScriptOf("前面 <script>alert(1)</script> 后面")).toBe("前面  后面");
  });

  it("a heading written with a line under it has no line read", () => {
    expect(speechScriptOf("标题\n===\n\n小节\n---\n\n正文")).toBe("标题\n\n小节\n\n正文");
  });

  it("a mark written to be seen stays as written", () => {
    expect(speechScriptOf("\\*不是斜体\\* 和 a*b")).toBe("*不是斜体* 和 a*b");
    // Nor is a star between digits emphasis.
    expect(speechScriptOf("算 2*3*4 和 x_y_z 就行。**加粗**还是加粗。")).toBe(
      "算 2*3*4 和 x_y_z 就行。加粗还是加粗。",
    );
  });

  it("footnote marks are not read", () => {
    expect(speechScriptOf("一句话[^1]。\n\n[^1]: 注释的内容。")).toBe("一句话。\n\n注释的内容。");
  });

  it("a formula is read without its dollars; a price keeps them", () => {
    expect(speechScriptOf("方程 $E = mc^2$ 和\n\n$$\\frac{a}{b}$$\n\n价格 $100。")).toBe(
      "方程 E = mc^2 和\n\n\\frac{a}{b}\n\n价格 $100。",
    );
  });

  it("the switch off: only the fenced code is cut, as before", () => {
    speechScriptFeatures.tidy = false;
    expect(speechScriptOf("## 标题\n\n```ts\nconst a = 1;\n```\n\n**要点**")).toBe(
      "## 标题\n\n\n\n**要点**",
    );
  });
});

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.ts";
import {
  completeTrailingMarks,
  markdownFeatures,
  MARKDOWN_CHAR_LIMIT,
  MARKDOWN_PARSE_LIMIT,
  renderMarkdownBlockHtml,
  splitMarkdownBlocks,
  splitReply,
  toSanitizedMarkdownHtml,
} from "./markdown.ts";

// The renderer of what a bot says (2026-12-27). A reply is cut into its blocks and each one is
// typeset on its own, so the blocks that are done keep their place while the rest streams; a
// mark the stream stopped in the middle of is closed for the screen; task lists keep their
// checkboxes, a short JSON block lies open, code is coloured. Each of these has a switch, and a
// switch off is the look before.

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

/** The page is in English unless a test says otherwise (the chrome is said in its language). */
beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(async () => {
  await i18n.setLocale("en");
});

/** The switches as given for a while, put back after — whatever happens in between. */
function withFeatures<T>(patch: Partial<typeof markdownFeatures>, run: () => T): T {
  const before = { ...markdownFeatures };
  Object.assign(markdownFeatures, patch);
  try {
    return run();
  } finally {
    Object.assign(markdownFeatures, before);
  }
}

const REPLY = [
  "我先看一下**配置文件**，再告诉你结论。",
  "",
  "要核对的有三处：",
  "",
  "- `kaijibot.json` 里的 **端口**",
  "- 鉴权开关",
  "",
  "### 先看端口",
  "",
  "| 项 | 值 |",
  "| --- | --- |",
  "| 端口 | 18789 |",
  "",
  "```json",
  '{ "port": 18789 }',
  "```",
  "",
].join("\n");

const TS_BLOCK = [
  "```ts",
  "// a comment",
  "const port = 18789; // trailing",
  'export function start(name = "x") {',
  "  return `hi ${name}`;",
  "}",
  "```",
  "",
].join("\n");
// marked's code text: the block's lines, without the newline its last one ends with.
const TS_CODE = TS_BLOCK.slice("```ts\n".length, -"\n```\n".length);

describe("splitMarkdownBlocks", () => {
  it("a reply is cut into the blocks it is made of, each one its own source", () => {
    const { blocks, tailOpen } = splitMarkdownBlocks(
      '看完了。\n\n**结论**：配置没问题。\n\n```json\n{"port": 18789}\n```\n',
    );
    expect(blocks.map((block) => block.raw)).toEqual([
      "看完了。",
      "**结论**：配置没问题。",
      '```json\n{"port": 18789}\n```\n',
    ]);
    // Where each one starts in the reply (what comes after the typeset ones is cut from there).
    expect(blocks.map((block) => block.start)).toEqual([0, 6, 21]);
    // The reply stopped inside its last block: a fence with no end yet.
    expect(blocks.map((block) => block.type)).toEqual(["paragraph", "paragraph", "code"]);
    expect(tailOpen).toBe(true);
  });

  it("every kind of block is one block: a list, a heading, a table, a fence", () => {
    expect(splitMarkdownBlocks(REPLY).blocks.map((block) => block.type)).toEqual([
      "paragraph",
      "paragraph",
      "list",
      "heading",
      "table",
      "code",
    ]);
  });

  it("a block typesets alone as it typeset inside the whole", () => {
    const { blocks } = splitMarkdownBlocks(REPLY);
    const apart = blocks.map((block) => renderMarkdownBlockHtml(block)).join("");
    expect(apart.replace(/\n/g, "")).toBe(toSanitizedMarkdownHtml(REPLY).replace(/\n/g, ""));
  });

  it("a link defined at the top of a reply is still a link in the blocks below", () => {
    const { blocks } = splitMarkdownBlocks("[id]: https://example.com\n\n见 [id]。\n");
    // The definition itself says nothing on the page; the blocks below it read it.
    expect(blocks.map((block) => block.type)).toEqual(["paragraph"]);
    expect(blocks[0]?.defs).toBe("[id]: https://example.com\n\n");
    expect(renderMarkdownBlockHtml(blocks[0]!)).toContain(
      '<a href="https://example.com" rel="noreferrer noopener" target="_blank">id</a>',
    );
  });

  it("a reply that grew keeps the blocks it had: the same ones, so the page does not typeset them again", () => {
    const first = splitMarkdownBlocks('看完了。\n\n```json\n{"port": 18').blocks;
    const grown = splitMarkdownBlocks('看完了。\n\n```json\n{"port": 18789}\n```\n').blocks;
    expect(grown).toHaveLength(2);
    expect(grown[0]).toBe(first[0]);
    expect(grown[1]).not.toBe(first[1]);
    // A different reply is not a reply that grew.
    expect(splitMarkdownBlocks("另一条。\n").blocks[0]).not.toBe(grown[0]);
  });

  it("a block that ended with a blank line is closed; the last line of a reply is not", () => {
    expect(splitMarkdownBlocks("完了。\n\n").tailOpen).toBe(false);
    expect(splitMarkdownBlocks("完了。\n").tailOpen).toBe(true);
    expect(splitMarkdownBlocks("").blocks).toEqual([]);
    expect(splitMarkdownBlocks("\n\n \n").tailOpen).toBe(false);
  });
});

describe("completeTrailingMarks", () => {
  it("closes the mark a reply stopped in the middle of", () => {
    expect(completeTrailingMarks("先说一句**重点")).toBe("先说一句**重点**");
    expect(completeTrailingMarks("看一下**配置文件")).toBe("看一下**配置文件**");
    expect(completeTrailingMarks("**粗** 和 ~~删")).toBe("**粗** 和 ~~删~~");
    expect(completeTrailingMarks("这是*斜体")).toBe("这是*斜体*");
    expect(completeTrailingMarks("值是 `port")).toBe("值是 `port`");
    expect(completeTrailingMarks("用 ``双`` 和 `单")).toBe("用 ``双`` 和 `单`");
    expect(completeTrailingMarks("[文档](https://example.com/a")).toBe(
      "[文档](https://example.com/a)",
    );
    // One inside the other: the later one closes first.
    expect(completeTrailingMarks("**加粗 `代码")).toBe("**加粗 `代码`**");
    // A line the stream broke: the mark closes on its own line.
    expect(completeTrailingMarks("**重点\n")).toBe("**重点**\n");
  });

  it("the marks that are words' own stay: globs, arithmetic, underscores", () => {
    // The model writes paths and sums with asterisks; none of these is a mark waiting for its end.
    const own = [
      "路径 src/**",
      "跑 src/**/file.ts 和 ui/**/*.bak",
      "**/*.ts 都要改",
      "2 ** 3 ** 4",
      "a**b 和 2**3",
      "__init__ 和 snake_case",
      "**",
      "看完了**",
      "用 * 表示乘法",
      "改成 *.ts",
      "~~",
      // A word the model hyphenated with an asterisk (found 2026-12-27): `a*b` had a star added
      // to it while it streamed, and the b went italics until the next letter came.
      "a*b",
      "函数 foo*bar",
      "版本 v2*alpha",
    ];
    for (const text of own) {
      expect(completeTrailingMarks(text)).toBe(text);
    }
  });

  it("a mark inside code is no mark; a text whose marks are closed is left as it is", () => {
    expect(completeTrailingMarks("`**不是加粗**")).toBe("`**不是加粗**`");
    expect(completeTrailingMarks("**加粗** 和 `代码` 与 [文档](https://example.com/a)")).toBe(
      "**加粗** 和 `代码` 与 [文档](https://example.com/a)",
    );
  });
});

describe("toSanitizedMarkdownHtml", () => {
  it("a task list keeps its checkboxes: checked as written, and not for clicking", () => {
    const doc = parse(
      toSanitizedMarkdownHtml("计划：\n\n- [x] 读完配置\n- [ ] 改端口\n- 普通项\n"),
    );
    const boxes = [...doc.querySelectorAll("input")];
    expect(boxes.map((box) => box.getAttribute("type"))).toEqual(["checkbox", "checkbox"]);
    expect(boxes.map((box) => box.hasAttribute("checked"))).toEqual([true, false]);
    expect(boxes.every((box) => box.hasAttribute("disabled"))).toBe(true);
    expect(doc.querySelectorAll("li")).toHaveLength(3);
  });

  it("a short JSON block lies open; a long one folds; other code does not fold at all", () => {
    // One header only (2026-12-27): the fold's own bar is the block's header, with the language,
    // the line count and the copy button in it. Before, a 「JSON · 6 lines」 bar stood over a
    // second header with the copy button, both visible on a short block.
    const short = parse(toSanitizedMarkdownHtml('```json\n{"port": 18789}\n```'));
    const details = short.querySelector("details")!;
    expect(details.hasAttribute("open")).toBe(true);
    expect(details.querySelectorAll(".code-block-header")).toHaveLength(0);
    const summary = details.querySelector("summary")!;
    expect(summary.querySelector(".code-block-lang")?.textContent).toBe("json");
    expect(summary.querySelector(".code-block-lines")).toBeNull();
    expect(summary.querySelector("button.code-block-copy")).not.toBeNull();
    const body = `{\n${Array.from({ length: 14 }, (_, i) => `  "k${i}": ${i}`).join(",\n")}\n}`;
    const fold = parse(toSanitizedMarkdownHtml("```json\n" + body + "\n```\n"));
    expect(fold.querySelector("details")?.hasAttribute("open")).toBe(false);
    expect(fold.querySelector("summary .code-block-lines")?.textContent).toBe("16 lines");
    expect(
      parse(toSanitizedMarkdownHtml("```ts\nconst a = 1\n```")).querySelector("details"),
    ).toBeNull();
  });

  it("the words of a block's chrome are said in the page's language", async () => {
    // Found 2026-12-27: 「JSON · 16 lines」 and the copy button's words were written into the
    // renderer in English, whatever the page's language — the vocabulary check compares key
    // sets and cannot see words that never went through the vocabulary.
    const body = `{\n${Array.from({ length: 14 }, (_, i) => `  "k${i}": ${i}`).join(",\n")}\n}`;
    const long = "```json\n" + body + "\n```\n";
    const english = parse(toSanitizedMarkdownHtml(long)).querySelector("button.code-block-copy")!;
    expect(english.getAttribute("aria-label")).toBe("Copy code");
    expect(english.querySelector(".code-block-copy__idle")?.textContent).toBe("Copy");
    expect(english.querySelector(".code-block-copy__done")?.textContent).toBe("Copied!");

    await i18n.setLocale("zh-CN");
    const zh = parse(toSanitizedMarkdownHtml(long));
    expect(zh.querySelector("summary .code-block-lines")?.textContent).toBe("16 行");
    const button = zh.querySelector("button.code-block-copy")!;
    expect(button.getAttribute("aria-label")).toBe("复制代码");
    expect(button.querySelector(".code-block-copy__idle")?.textContent).toBe("复制");
    expect(button.querySelector(".code-block-copy__done")?.textContent).toBe("已复制");
    expect(toSanitizedMarkdownHtml("x".repeat(MARKDOWN_CHAR_LIMIT + 500))).toContain(
      `这条回复太长，没法完整显示：共 ${MARKDOWN_CHAR_LIMIT + 500} 字，这里只显示前 ${MARKDOWN_CHAR_LIMIT} 字。`,
    );
  });

  it("code is coloured — keywords, strings, numbers, comments — and the copy still copies the code itself", () => {
    const doc = parse(toSanitizedMarkdownHtml(TS_BLOCK));
    const code = doc.querySelector("pre code")?.innerHTML;
    expect(code).toContain('<span class="tok-c">// a comment</span>');
    expect(code).toContain(
      '<span class="tok-k">const</span> port = <span class="tok-n">18789</span>;',
    );
    expect(code).toContain('<span class="tok-c">// trailing</span>');
    expect(code).toContain(
      '<span class="tok-k">export</span> <span class="tok-k">function</span> <span class="tok-f">start</span>',
    );
    expect(code).toContain('<span class="tok-s">"x"</span>');
    // The words are the code, letter for letter, and the button's copy is the code with no colours.
    expect(doc.querySelector("pre code")?.textContent).toBe(TS_CODE);
    expect(doc.querySelector("button.code-block-copy")?.getAttribute("data-code")).toBe(TS_CODE);
  });

  it("code with no language is coloured too, and a colour's hash is no comment", () => {
    const code = parse(
      toSanitizedMarkdownHtml(
        "```\nnpm i pkg # comment\ncolor: #fff\nsee https://example.com/a#b and 'quoted' 42\n```",
      ),
    ).querySelector("pre code")?.innerHTML;
    expect(code).toContain('<span class="tok-c"># comment</span>');
    expect(code).toContain("color: #fff");
    expect(code).toContain("example.com/a#b and");
    expect(code).toContain(`<span class="tok-s">'quoted'</span> <span class="tok-n">42</span>`);
  });

  it("a shell variable and a comment are told apart; python's keywords too", () => {
    const sh = parse(
      toSanitizedMarkdownHtml("```sh\nPORT=18789 npm run start -- --port $PORT  # note\n```"),
    ).querySelector("pre code")?.innerHTML;
    expect(sh).toContain(
      'PORT=<span class="tok-n">18789</span> npm run start -- --port <span class="tok-var">$PORT</span>',
    );
    expect(sh).toContain('<span class="tok-c"># note</span>');
    const py = parse(
      toSanitizedMarkdownHtml('```python\n# read\ndef load(path="x"):\n    return None\n```'),
    ).querySelector("pre code")?.innerHTML;
    expect(py).toBe(
      '<span class="tok-c"># read</span>\n<span class="tok-k">def</span> <span class="tok-f">load</span>(path=<span class="tok-s">"x"</span>):\n    <span class="tok-k">return</span> <span class="tok-b">None</span>',
    );
  });

  it("JSON has its keys apart from its values", () => {
    const code = parse(toSanitizedMarkdownHtml('```json\n{"port": 18789}\n```')).querySelector(
      "pre code",
    )?.innerHTML;
    expect(code).toBe('{<span class="tok-key">"port"</span>: <span class="tok-n">18789</span>}');
  });

  it("what was kept out is still kept out: raw tags shown as words, scripts and bad links off", () => {
    const html = toSanitizedMarkdownHtml(
      "[点我](javascript:alert(1)) 和 <script>alert(1)</script> ![x](http://e/x.png)",
    );
    // The bad link keeps its words and loses its href; the raw tag is words. The web picture
    // is its words as a link (images and files below), fetched by no one.
    expect(html).toContain("<p><a>点我</a> 和 &lt;script&gt;alert(1)&lt;/script&gt; ");
    expect(html).toContain(
      '<a class="markdown-image-link" href="http://e/x.png" target="_blank" rel="noreferrer noopener" title="',
    );
    expect(html).toContain(">x</a></p>\n");
    expect(toSanitizedMarkdownHtml('<input type="text" onfocus="alert(1)">')).toContain(
      "&lt;input",
    );
    // Inside a code block a tag is a word of the code (the copy button's attribute carries the
    // code as written, in quotes).
    const tag = parse(toSanitizedMarkdownHtml("```html\n<img src=x onerror=alert(1)>\n```"));
    expect(tag.querySelectorAll("img")).toHaveLength(0);
    expect(tag.querySelector("pre code")?.innerHTML).toBe(
      '<span class="tok-k">&lt;img</span> src=x onerror=alert(<span class="tok-n">1</span>)&gt;',
    );
  });

  it("a switch off is the look before", () => {
    const task = "计划：\n\n- [x] 读完配置\n- [ ] 改端口\n- 普通项\n";
    expect(withFeatures({ taskCheckboxes: false }, () => toSanitizedMarkdownHtml(task))).toBe(
      "<p>计划：</p>\n<ul>\n<li> 读完配置</li>\n<li> 改端口</li>\n<li>普通项</li>\n</ul>\n",
    );
    const folded = withFeatures({ jsonOpenLines: 0 }, () =>
      toSanitizedMarkdownHtml('```json\n{"port": 18789}\n```'),
    );
    expect(folded).toContain('<details class="json-collapse"><summary');
    expect(parse(folded).querySelector("details")?.hasAttribute("open")).toBe(false);
    const plain = withFeatures({ highlight: false }, () => toSanitizedMarkdownHtml(TS_BLOCK));
    expect(plain).toContain(`<pre><code class="language-ts">${TS_CODE}</code></pre>`);
    expect(plain).not.toContain("tok-");
    // The colours wrap the words; they do not change one of them.
    const coloured = parse(toSanitizedMarkdownHtml(TS_BLOCK)).querySelector("pre code");
    expect(coloured?.textContent).toBe(parse(plain).querySelector("pre code")?.textContent);
    expect(
      [...(coloured?.querySelectorAll("span") ?? [])].every((span) =>
        /^tok-[a-z]+$/.test(span.className),
      ),
    ).toBe(true);
    // On again once the switches are put back: the cache knows which look it is holding.
    expect(toSanitizedMarkdownHtml(TS_BLOCK)).toContain("tok-");
  });

  it("a reply too long to typeset stays readable text, as before", () => {
    const huge = "日志一行\n".repeat(MARKDOWN_PARSE_LIMIT / 5 + 10);
    const html = toSanitizedMarkdownHtml(huge);
    expect(html).toContain('class="markdown-plain-text-fallback"');
    expect(html).not.toContain("<p>");
    const cut = toSanitizedMarkdownHtml("x".repeat(MARKDOWN_CHAR_LIMIT + 500));
    expect(cut).toContain(
      `This reply is too long to show whole: ${MARKDOWN_CHAR_LIMIT + 500} characters in all, the first ${MARKDOWN_CHAR_LIMIT} are shown.`,
    );
  });

  it("the colours cost no more than the code is long", () => {
    // Patterns a backtracking regex would chew on for minutes: each one comes back with output
    // in proportion to its length (and inside the test's own time).
    for (const evil of [
      '("'.repeat(20_000),
      "(".repeat(40_000),
      "a/**/".repeat(10_000),
      "#".repeat(40_000),
      '"\\'.repeat(20_000),
      "`${".repeat(13_000),
      "'".repeat(40_000),
      "1 ".repeat(20_000),
    ]) {
      const html = toSanitizedMarkdownHtml("```\n" + evil + "\n```");
      expect(html.length).toBeLessThan(evil.length * 33 + 2_000);
    }
  });
});

describe("splitReply: what a long page typesets", () => {
  it("a reply of a usual length is typeset whole, and nothing is left over", () => {
    expect(splitReply(REPLY)).toEqual({
      blocks: splitMarkdownBlocks(REPLY).blocks,
      rest: null,
      truncated: null,
      tailOpen: true,
    });
  });

  it("a long reply: the first blocks are typeset up to the parse limit, the rest is cut from where they end", () => {
    const long = `${REPLY}\n${"后面的话。\n\n".repeat(MARKDOWN_PARSE_LIMIT / 5 + 200)}`;
    const plan = splitReply(long);
    expect(plan.blocks.length).toBeGreaterThan(5);
    expect(plan.blocks.length).toBeLessThan(splitMarkdownBlocks(long).blocks.length);
    const typeset = plan.blocks.reduce((sum, block) => sum + block.raw.length, 0);
    expect(typeset).toBeLessThanOrEqual(MARKDOWN_PARSE_LIMIT);
    expect(plan.rest).toBe(long.slice(plan.blocks.at(-1)!.start + plan.blocks.at(-1)!.raw.length));
    expect(plan.rest!.startsWith("\n\n后面的话。")).toBe(true);
    expect(plan.truncated).toBeNull();
  });

  it("one block longer than the limit typesets nothing: the whole reply is text", () => {
    const one = "字".repeat(MARKDOWN_PARSE_LIMIT + 1);
    expect(splitReply(one)).toEqual({ blocks: [], rest: one, truncated: null, tailOpen: false });
  });

  it("a reply past the character limit is cut, and says by how much", () => {
    const plan = splitReply("x".repeat(MARKDOWN_CHAR_LIMIT + 500));
    expect(plan.truncated).toEqual({
      total: MARKDOWN_CHAR_LIMIT + 500,
      shown: MARKDOWN_CHAR_LIMIT,
    });
    expect(plan.blocks).toEqual([]);
    expect(plan.rest).toHaveLength(MARKDOWN_CHAR_LIMIT);
  });
});

describe("renderMarkdownBlockHtml while the block still streams", () => {
  it("the mark the stream stopped in is closed, and a JSON block lies open until it is done", () => {
    const tail = splitMarkdownBlocks("先说一句**重点").blocks[0]!;
    expect(renderMarkdownBlockHtml(tail, { live: true })).toBe(
      "<p>先说一句<strong>重点</strong></p>\n",
    );
    expect(renderMarkdownBlockHtml(tail)).toBe("<p>先说一句**重点</p>\n");
    // A long block folds once it is done, and lies open while it is still being written.
    const body = `{\n${Array.from({ length: 14 }, (_, i) => `  "k${i}": ${i}`).join(",\n")}\n}`;
    const json = splitMarkdownBlocks("```json\n" + body + "\n```\n").blocks[0]!;
    expect(renderMarkdownBlockHtml(json, { live: true })).toContain(
      '<details open="" class="json-collapse">',
    );
    expect(renderMarkdownBlockHtml(json)).not.toContain("<details open");
  });

  it("a mark inside a code block is the code's own, streaming or not", () => {
    const code = splitMarkdownBlocks("```txt\na ** b\n").blocks[0]!;
    expect(renderMarkdownBlockHtml(code, { live: true })).toContain("a ** b");
  });

  it("the switch off: a streaming block typesets as a finished one", () => {
    const tail = splitMarkdownBlocks("先说一句**重点").blocks[0]!;
    expect(
      withFeatures({ completeTail: false }, () => renderMarkdownBlockHtml(tail, { live: true })),
    ).toBe("<p>先说一句**重点</p>\n");
  });
});

describe("the small tags a reply writes", () => {
  // 2026-12-27: a bot writing H<sub>2</sub>O or 「按 <kbd>Ctrl</kbd>」 had its tags shown as source,
  // the way any raw HTML is. A line break, a subscript, a superscript, a key, an underline and a
  // highlight are markup; everything else is still shown as written.
  const SMALL = [
    "水是 H<sub>2</sub>O，面积 a<sup>2</sup>。",
    "",
    "按 <kbd>Ctrl</kbd> + <kbd>C</kbd>复制。<u>下划线</u> 和 <mark>重点</mark>。<br>换行之后。",
  ].join("\n");

  it("are typeset: a break, a subscript, a superscript, a key, an underline, a highlight", () => {
    expect(toSanitizedMarkdownHtml(SMALL)).toBe(
      "<p>水是 H<sub>2</sub>O，面积 a<sup>2</sup>。</p>\n<p>按 <kbd>Ctrl</kbd> + <kbd>C</kbd>复制。<u>下划线</u> 和 <mark>重点</mark>。<br>换行之后。</p>\n",
    );
    // Written with capitals, with spaces, self-closed — still the tag.
    expect(toSanitizedMarkdownHtml("a<BR/>b<BR />c<br   >d")).toBe("<p>a<br>b<br>c<br>d</p>\n");
    expect(toSanitizedMarkdownHtml("<MARK>x</MARK>")).toBe("<p><mark>x</mark></p>\n");
  });

  it("carry no attributes, whatever came with them", () => {
    expect(
      toSanitizedMarkdownHtml('<sub class="x" onclick="alert(1)">2</sub><br clear="all">'),
    ).toBe("<p><sub>2</sub><br></p>\n");
  });

  it("any other tag is still shown as written", () => {
    expect(
      toSanitizedMarkdownHtml('<b>粗</b> 和 <span style="x">span</span> 和 <div>d</div>'),
    ).toBe(
      '<p>&lt;b&gt;粗&lt;/b&gt; 和 &lt;span style="x"&gt;span&lt;/span&gt; 和 &lt;div&gt;d&lt;/div&gt;</p>\n',
    );
    // A tag in code is a word of the code, small or not.
    expect(toSanitizedMarkdownHtml("用 `<br>` 换行，`<kbd>` 也是")).toBe(
      "<p>用 <code>&lt;br&gt;</code> 换行，<code>&lt;kbd&gt;</code> 也是</p>\n",
    );
    // …and in a fence.
    const fence = parse(toSanitizedMarkdownHtml("```html\n<br>\n```"));
    expect(fence.querySelectorAll("br")).toHaveLength(0);
  });

  it("the switch off: every tag is shown as written, as before", () => {
    withFeatures({ inlineTags: false }, () => {
      expect(toSanitizedMarkdownHtml("a<br>b 和 H<sub>2</sub>O")).toBe(
        "<p>a&lt;br&gt;b 和 H&lt;sub&gt;2&lt;/sub&gt;O</p>\n",
      );
    });
  });

  it("the same block by block, and a tag the stream stopped inside is closed for the screen", () => {
    const { blocks } = splitMarkdownBlocks("按 <kbd>Ctrl</kbd>。");
    expect(renderMarkdownBlockHtml(blocks[0]!)).toBe("<p>按 <kbd>Ctrl</kbd>。</p>\n");
    const cut = splitMarkdownBlocks("面积 a<sup");
    expect(renderMarkdownBlockHtml(cut.blocks[0]!, { live: true })).toBe(
      "<p>面积 a<sup></sup></p>\n",
    );
  });
});

describe("completeTrailingMarks with a tag", () => {
  it("closes a small tag the stream stopped inside; anything after `<` that is not one stays", () => {
    expect(completeTrailingMarks("面积 a<sup")).toBe("面积 a<sup>");
    expect(completeTrailingMarks("按 <k")).toBe("按 <kbd>");
    expect(completeTrailingMarks("换行<br")).toBe("换行<br>");
    expect(completeTrailingMarks('<sub class="x"')).toBe('<sub class="x">');
    // `<` on its own, a comparison, a tag that is not one of the small ones.
    expect(completeTrailingMarks("当 x<")).toBe("当 x<");
    expect(completeTrailingMarks("当 x<n")).toBe("当 x<n");
    expect(completeTrailingMarks("一个 <di")).toBe("一个 <di");
    // Mid-text a complete tag is not the stream's end.
    expect(completeTrailingMarks("a<br>b 和 c<")).toBe("a<br>b 和 c<");
  });
});

describe("formulas", () => {
  // 2026-12-27: a reply's `$E = mc^2$` was shown with its dollars. The renderer makes each
  // formula a placeholder carrying its TeX (shown as the source until the page has KaTeX:
  // components/math.ts), inline or on lines of its own.
  const inline = (tex: string) => `<span class="math-tex" data-tex="${tex}">${tex}</span>`;
  const display = (tex: string) =>
    `<span class="math-tex math-tex--display" data-display="1" data-tex="${tex}">${tex}</span>`;

  it("inline, on its own lines, and inside a paragraph", () => {
    expect(toSanitizedMarkdownHtml("质能方程 $E = mc^2$ 很有名。")).toBe(
      `<p>质能方程 ${inline("E = mc^2")} 很有名。</p>\n`,
    );
    const tex = "\\int_0^1 x^2\\,dx = \\frac{1}{3}";
    expect(toSanitizedMarkdownHtml(`公式：\n\n$$\n${tex}\n$$\n\n完毕。`)).toBe(
      `<p>公式：</p>\n${display(tex)}\n<p>完毕。</p>\n`,
    );
    expect(toSanitizedMarkdownHtml(`看 $$a^2+b^2=c^2$$ 这里`)).toBe(
      `<p>看 ${display("a^2+b^2=c^2")} 这里</p>\n`,
    );
    // A formula is a block of its own.
    expect(splitMarkdownBlocks(`前\n\n$$x^2$$\n\n后`).blocks.map((block) => block.type)).toEqual([
      "paragraph",
      "math",
      "paragraph",
    ]);
  });

  it("a dollar that is a price stays a dollar", () => {
    const text = "总价 $100 和 $200，$x$ 是变量，US$5 也是。";
    expect(toSanitizedMarkdownHtml(text)).toBe(
      `<p>总价 $100 和 $200，${inline("x")} 是变量，US$5 也是。</p>\n`,
    );
    // …so does one with spaces, one unclosed, and one in code. A display formula inside a
    // line is one paragraph, not three blocks.
    expect(toSanitizedMarkdownHtml("a $ x $ b 和 $y 没有 5 元")).toBe(
      "<p>a $ x $ b 和 $y 没有 5 元</p>\n",
    );
    expect(toSanitizedMarkdownHtml("看 $$a^2+b^2=c^2$$ 这里，$$b$$ 也是")).toBe(
      `<p>看 ${display("a^2+b^2=c^2")} 这里，${display("b")} 也是</p>\n`,
    );
    expect(toSanitizedMarkdownHtml("`$x$` 和 `$$x$$`")).toBe(
      "<p><code>$x$</code> 和 <code>$$x$$</code></p>\n",
    );
  });

  it("the TeX is carried as an attribute and as words, whatever it holds", () => {
    const html = toSanitizedMarkdownHtml('$a"<b onclick="x">c$');
    expect(parse(html).querySelector("b, span[onclick]")).toBeNull();
    expect(parse(html).querySelector(".math-tex")?.getAttribute("data-tex")).toBe(
      'a"<b onclick="x">c',
    );
  });

  it("the switch off: the dollars stay, as before", () => {
    withFeatures({ math: false }, () => {
      expect(toSanitizedMarkdownHtml("$E = mc^2$ 和 $$x^2$$")).toBe(
        "<p>$E = mc^2$ 和 $$x^2$$</p>\n",
      );
    });
  });

  it("while it streams, a formula the reply stopped inside is closed for the screen", () => {
    expect(completeTrailingMarks("公式 $E = m")).toBe("公式 $E = m$");
    expect(completeTrailingMarks("公式 $$a^2")).toBe("公式 $$a^2$$");
    // A price is not a formula opened.
    expect(completeTrailingMarks("总价 $100")).toBe("总价 $100");
    expect(completeTrailingMarks("总价 $")).toBe("总价 $");
    expect(completeTrailingMarks("公式 $x$ 和")).toBe("公式 $x$ 和");
  });
});

// Images and files in a reply (2026-12-27). Only two kinds of picture show: one the reply
// carries inline, and one served by the page's own origin — the gateway. A picture from the web
// is never fetched by the page (the reader decides, by following its link); a file on this
// machine cannot be opened by a page at all, so its path is shown to copy. Before, every picture
// but the inline one was its alt text, and a link to a local file lost its path.
describe("images and files in a reply", () => {
  const origin = window.location.origin;
  const INLINE = "data:image/png;base64,iVBORw0KGgo=";
  const sources = (html: string) =>
    [...parse(html).querySelectorAll("img")].map((img) => img.getAttribute("src"));

  it("shows a picture the reply carries inline and one the gateway serves", () => {
    const html = toSanitizedMarkdownHtml(
      `![图一](${INLINE})\n\n![头像](${origin}/avatar/main.png)\n\n![附件](/plugins/x/public/a.png)`,
    );
    expect(sources(html)).toEqual([INLINE, `${origin}/avatar/main.png`, "/plugins/x/public/a.png"]);
    expect(parse(html).querySelectorAll("img.markdown-inline-image")).toHaveLength(3);
  });

  it("a picture from the web is never fetched: its words are a link the reader may follow", () => {
    const doc = parse(toSanitizedMarkdownHtml("![封面](https://example.com/a.png)"));
    expect(doc.querySelector("img")).toBeNull();
    const link = doc.querySelector("a.markdown-image-link");
    expect(link?.getAttribute("href")).toBe("https://example.com/a.png");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noreferrer noopener");
    expect(link?.textContent).toBe("封面");
    // Another host, written without its scheme, is the web all the same.
    expect(
      parse(toSanitizedMarkdownHtml("![y](//cdn.example.com/a.png)")).querySelector("img"),
    ).toBeNull();
    expect(
      parse(toSanitizedMarkdownHtml("![y](//cdn.example.com/a.png)"))
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("//cdn.example.com/a.png");
    // Another port on this machine is not the page's own origin either.
    expect(
      parse(
        toSanitizedMarkdownHtml(`![x](${origin.replace(/:\d+$/, "")}:18789/a.png)`),
      ).querySelector("img"),
    ).toBeNull();
    // Without words of its own a picture is called an image.
    expect(
      parse(toSanitizedMarkdownHtml("![](https://example.com/a.png)")).querySelector("a")
        ?.textContent,
    ).toBe("image");
  });

  it("a picture that is a file on this machine shows where it is — a page cannot open it", () => {
    const doc = parse(
      toSanitizedMarkdownHtml(
        "![生成的图](/Users/kaiji/.kaijibot/workspace/generated-images/a.png) 和 ![b](file:///tmp/b.png)",
      ),
    );
    expect(doc.querySelector("img, a")).toBeNull();
    expect(
      [...doc.querySelectorAll(".markdown-local-file")].map((node) => node.textContent),
    ).toEqual(["生成的图 /Users/kaiji/.kaijibot/workspace/generated-images/a.png", "b /tmp/b.png"]);
  });

  it("a link to a file on this machine shows the path instead of a dead link", () => {
    const doc = parse(toSanitizedMarkdownHtml("[报告](/Users/kaiji/reports/2026-12.pdf)"));
    expect(doc.querySelector("a")).toBeNull();
    expect(doc.querySelector(".markdown-local-file")?.textContent).toBe(
      "报告 /Users/kaiji/reports/2026-12.pdf",
    );
    expect(doc.querySelector(".markdown-local-file code")?.textContent).toBe(
      "/Users/kaiji/reports/2026-12.pdf",
    );
    // A web link is a link as before, under the same words.
    expect(
      parse(toSanitizedMarkdownHtml("[站点](https://example.com)"))
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("https://example.com");
  });

  it("the switch off: only the inline picture shows, as before", () => {
    withFeatures({ images: false }, () => {
      const doc = parse(
        toSanitizedMarkdownHtml(
          `![图一](${INLINE})\n\n![头像](${origin}/avatar/main.png)\n\n![封面](https://example.com/a.png)\n\n[报告](/Users/kaiji/reports/2026-12.pdf)`,
        ),
      );
      expect(sources(toSanitizedMarkdownHtml(`![图一](${INLINE})`))).toEqual([INLINE]);
      // No picture link; the local link is the anchor to this page's own address there used to be.
      expect(doc.querySelector(".markdown-image-link")).toBeNull();
      expect(doc.querySelector(".markdown-local-file")).toBeNull();
      expect([...doc.querySelectorAll("a[href]")].map((node) => node.getAttribute("href"))).toEqual(
        ["/Users/kaiji/reports/2026-12.pdf"],
      );
      expect(doc.body.textContent).toContain("头像");
      expect(doc.body.textContent).toContain("封面");
      expect(doc.body.textContent).toContain("报告");
    });
  });
});

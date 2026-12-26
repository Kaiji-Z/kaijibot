import { describe, expect, it } from "vitest";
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
    const short = parse(toSanitizedMarkdownHtml('```json\n{"port": 18789}\n```'));
    expect(short.querySelector("details")?.hasAttribute("open")).toBe(true);
    expect(short.querySelector("summary")?.textContent).toBe("JSON");
    const body = `{\n${Array.from({ length: 14 }, (_, i) => `  "k${i}": ${i}`).join(",\n")}\n}`;
    const fold = parse(toSanitizedMarkdownHtml("```json\n" + body + "\n```\n"));
    expect(fold.querySelector("details")?.hasAttribute("open")).toBe(false);
    expect(fold.querySelector("summary")?.textContent).toBe("JSON · 16 lines");
    expect(
      parse(toSanitizedMarkdownHtml("```ts\nconst a = 1\n```")).querySelector("details"),
    ).toBeNull();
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
    expect(
      toSanitizedMarkdownHtml(
        "[点我](javascript:alert(1)) 和 <script>alert(1)</script> ![x](http://e/x.png)",
      ),
    ).toBe("<p><a>点我</a> 和 &lt;script&gt;alert(1)&lt;/script&gt; x</p>\n");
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
    expect(
      withFeatures({ jsonOpenLines: 0 }, () =>
        toSanitizedMarkdownHtml('```json\n{"port": 18789}\n```'),
      ),
    ).toContain('<details class="json-collapse"><summary>JSON</summary>');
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
      `… truncated (${MARKDOWN_CHAR_LIMIT + 500} chars, showing first ${MARKDOWN_CHAR_LIMIT}).`,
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

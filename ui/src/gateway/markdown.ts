// What a bot says, as HTML. It started as a verbatim copy of the old UI's ui/src/ui/markdown.ts
// (2026-12-20, T2.3; that UI is gone from the repo). Since 2026-12-27 a reply is typeset a block
// at a time: `splitMarkdownBlocks` cuts it where marked would, `renderMarkdownBlockHtml` typesets
// one block, and components/MarkdownView.tsx keeps the blocks that are done while the rest
// streams — before, every frame of the stream wrote the whole bubble again. A reply shown
// finished is still one call: `toSanitizedMarkdownHtml`.

import DOMPurify from "dompurify";
import { marked, type Renderer, type Token, type Tokens } from "marked";
import { i18n, t } from "../i18n/lib/translate.ts";
import { highlightCode } from "./code-highlight.ts";
import { normalizeLowercaseStringOrEmpty } from "./string-coerce.ts";

/** The switches of the renderer (2026-12-27), each one a way back to the look before it. */
export const markdownFeatures: {
  /** A reply is typeset a block at a time (components/MarkdownView.tsx); off = the whole text at once. */
  blocks: boolean;
  /** While a reply streams, the mark it stopped in the middle of is closed for the screen; off = shown as written. */
  completeTail: boolean;
  /** Code's colours (code-highlight.ts); off = the plain text. */
  highlight: boolean;
  /** A task list keeps its checkboxes; off = the filter takes them off, as before. */
  taskCheckboxes: boolean;
  /** A fenced JSON block up to this many lines lies open; a longer one folds. `0` folds them all, as before. */
  jsonOpenLines: number;
  /** The small tags a reply writes are markup — `<br>`, `<sub>`, `<sup>`, `<kbd>`, `<u>`, `<mark>`;
   *  off = shown as written, the way every raw tag is. */
  inlineTags: boolean;
  /** A formula in TeX (`$…$`, `$$…$$`) is typeset with KaTeX on the page (components/math.ts);
   *  off = its dollars stay, as before. */
  math: boolean;
  /** A picture shows when the reply carries it inline or the page's own origin — the gateway —
   *  serves it; one from the web is a link, never fetched; a file on this machine shows its
   *  path. Off = only the inline picture shows, every other one is its alt text, as before. */
  images: boolean;
} = {
  blocks: true,
  completeTail: true,
  highlight: true,
  taskCheckboxes: true,
  jsonOpenLines: 10,
  inlineTags: true,
  math: true,
  images: true,
};

/** The tags a reply may write as markup (2026-12-27): a line break, a subscript, a superscript,
 *  a key, an underline, a highlight. A bot writing H<sub>2</sub>O had its tag shown as source,
 *  the way any raw HTML is — and still does for every other tag. */
const SMALL_TAGS: readonly string[] = ["br", "sub", "sup", "kbd", "u", "mark"];

/** The tag a raw token of a reply is, when it is one of the small ones — clean, with nothing
 *  that came with it; `null` when it is anything else (shown as written). */
function smallTagOf(text: string): string | null {
  if (!markdownFeatures.inlineTags) {
    return null;
  }
  const match = /^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*)?\s*\/?\s*>$/.exec(text);
  if (!match) {
    return null;
  }
  const name = match[2]!.toLowerCase();
  if (!SMALL_TAGS.includes(name)) {
    return null;
  }
  if (name === "br") {
    return "<br>";
  }
  return match[1] ? `</${name}>` : `<${name}>`;
}

/** The one helper this file took from the old UI's format.ts, inlined (T2.3). */
function truncateText(
  value: string,
  max: number,
): {
  text: string;
  truncated: boolean;
  total: number;
} {
  if (value.length <= max) {
    return { text: value, truncated: false, total: value.length };
  }
  return { text: value.slice(0, max), truncated: true, total: value.length };
}

const allowedTags = [
  "a",
  "b",
  "blockquote",
  "br",
  "button",
  "code",
  "del",
  "details",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "hr",
  "i",
  "li",
  "ol",
  "p",
  "pre",
  "span",
  "strong",
  "summary",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
  "img",
];

const allowedAttrs = [
  "class",
  "href",
  "rel",
  "target",
  "title",
  "start",
  "src",
  "alt",
  "data-code",
  "type",
  "aria-label",
  "open",
  "data-tex",
  "data-display",
];

/** What the filter lets through. The one `input` a reply may hold is marked's own task-list
 *  checkbox (the hook below takes off any other); a reply's raw HTML is escaped before this,
 *  all but the small tags (`smallTagOf`). */
function sanitizeOptionsOf(): {
  ALLOWED_TAGS: string[];
  ALLOWED_ATTR: string[];
  ADD_DATA_URI_TAGS: string[];
} {
  const checkboxes = markdownFeatures.taskCheckboxes;
  const tags = checkboxes ? [...allowedTags, "input"] : allowedTags;
  return {
    ALLOWED_TAGS: markdownFeatures.inlineTags ? [...tags, ...SMALL_TAGS] : tags,
    ALLOWED_ATTR: checkboxes ? [...allowedAttrs, "checked", "disabled"] : allowedAttrs,
    ADD_DATA_URI_TAGS: ["img"],
  };
}

let hooksInstalled = false;
export const MARKDOWN_CHAR_LIMIT = 140_000;
export const MARKDOWN_PARSE_LIMIT = 40_000;
const MARKDOWN_CACHE_LIMIT = 200;
const MARKDOWN_CACHE_MAX_CHARS = 50_000;
const INLINE_DATA_IMAGE_RE = /^data:image\/[a-z0-9.+-]+;base64,/i;
const FILE_URL_RE = /^file:\/\//i;
const HOME_PATH_RE = /^~\//;
const WINDOWS_PATH_RE = /^[a-z]:[\\/]/i;
/** Where a machine keeps people's files. A path under one of these is a file; any other leading
 *  slash is an address (`/avatar/main.png`). */
const FILE_ROOT_RE = /^\/(?:Users|home|root|tmp|private|var|opt|mnt|media|data|srv|etc|sdcard)\//;
const HAS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

/** Where a picture or a link points. */
type Target = "inline" | "own" | "file" | "web" | "none";

/**
 * `inline`: a picture the text carries. `own`: the page's own origin — the gateway that serves
 * the page, which is this machine or the one it runs on. `file`: a file on this machine, written
 * as a path. `web`: somewhere else on the web. `none`: a scheme a reply has no business linking
 * to (the filter takes those off anyway).
 */
function targetOf(href: string): Target {
  if (INLINE_DATA_IMAGE_RE.test(href)) {
    return "inline";
  }
  if (FILE_URL_RE.test(href) || HOME_PATH_RE.test(href) || WINDOWS_PATH_RE.test(href)) {
    return "file";
  }
  if (!HAS_SCHEME_RE.test(href)) {
    if (FILE_ROOT_RE.test(href)) {
      return "file";
    }
    // The page's own address (`/avatar/main.png`, `docs/a.png`) — or another host, written
    // without its scheme (`//cdn.example.com/a.png`): the browser resolves both against the page.
    try {
      return new URL(href, window.location.href).origin === window.location.origin ? "own" : "web";
    } catch {
      return "none";
    }
  }
  let url: URL;
  try {
    url = new URL(href, window.location.href);
  } catch {
    return "none";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "none";
  }
  return url.origin === window.location.origin ? "own" : "web";
}

/** A local file's path as a person reads it: a `file:` URL is its path. */
function pathOf(href: string): string {
  return href.replace(FILE_URL_RE, "");
}

/** A file on this machine, as a page can show it: its name and where it is, to copy. A page
 *  served over the network cannot open it. */
function localFileHtml(labelHtml: string, path: string): string {
  return `<span class="markdown-local-file" title="${escapeHtml(t("markdown.localFile"))}">${labelHtml} <code>${escapeHtml(path)}</code></span>`;
}
const markdownCache = new Map<string, string>();
const TAIL_LINK_BLUR_CLASS = "chat-link-tail-blur";
const TRAILING_CJK_TAIL_RE = /([\u4E00-\u9FFF\u3000-\u303F\uFF01-\uFF5E\s]+)$/;

/** Which look the switches hold — and in which language: the words of a block's chrome are said
 *  in the page's (2026-12-27), so the cache keeps one copy of a text for each. */
const lookOf = () =>
  `${i18n.getLocale()}\u0000${markdownFeatures.highlight ? 1 : 0}${markdownFeatures.taskCheckboxes ? 1 : 0}${markdownFeatures.jsonOpenLines}\u0000${markdownFeatures.inlineTags ? 1 : 0}${markdownFeatures.math ? 1 : 0}${markdownFeatures.images ? 1 : 0}`;

function getCachedMarkdown(key: string): string | null {
  const cached = markdownCache.get(key);
  if (cached === undefined) {
    return null;
  }
  markdownCache.delete(key);
  markdownCache.set(key, cached);
  return cached;
}

function setCachedMarkdown(key: string, value: string) {
  markdownCache.set(key, value);
  if (markdownCache.size <= MARKDOWN_CACHE_LIMIT) {
    return;
  }
  const oldest = markdownCache.keys().next().value;
  if (oldest) {
    markdownCache.delete(oldest);
  }
}

function installHooks() {
  if (hooksInstalled) {
    return;
  }
  hooksInstalled = true;

  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    // Only marked's task-list checkbox may be an input; one that came any other way is taken off.
    if (node instanceof HTMLInputElement) {
      if (node.getAttribute("type") !== "checkbox") {
        node.remove();
      }
      return;
    }
    if (!(node instanceof HTMLAnchorElement)) {
      return;
    }
    const href = node.getAttribute("href");
    if (!href) {
      return;
    }

    // Block dangerous URL schemes (javascript:, data:, vbscript:, etc.)
    try {
      const url = new URL(href, window.location.href);
      if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") {
        node.removeAttribute("href");
        return;
      }
    } catch {
      // Relative URLs are fine; malformed absolute URLs with dangerous schemes
      // will fail to parse and keep their href — but DOMPurify already strips
      // javascript: by default. This is defense-in-depth.
    }

    node.setAttribute("rel", "noreferrer noopener");
    node.setAttribute("target", "_blank");
    if (normalizeLowercaseStringOrEmpty(href).includes("tail")) {
      node.classList.add(TAIL_LINK_BLUR_CLASS);
    }
  });
}

// Extension to prevent auto-linking algorithms from swallowing adjacent CJK characters.
const cjkAutoLinkExtension = {
  name: "url",
  level: "inline",
  // Indicate where an auto-link might start
  start(src: string) {
    const match = src.match(/https?:\/\//i);
    return match ? match.index! : -1;
  },
  tokenizer(src: string) {
    // GFM standard regex for auto-links
    const rule = /^https?:\/\/[^\s<]+[^<.,:;"')\]\s]/i;
    const match = rule.exec(src);
    if (match) {
      let urlText = match[0];

      // Stop before any CJK character or typical punctuation following CJK
      // This stops link boundaries from bleeding into mixed-language paragraphs.
      const cjkMatch = urlText.match(TRAILING_CJK_TAIL_RE);
      if (cjkMatch) {
        urlText = urlText.substring(0, urlText.length - cjkMatch[1].length);
      }

      return {
        type: "link",
        raw: urlText,
        text: urlText,
        href: urlText,
        tokens: [
          {
            type: "text",
            raw: urlText,
            text: urlText,
          },
        ],
      };
    }
  },
};

// A formula (2026-12-27). The rules are KaTeX's own auto-render's: a `$` opens a formula when a
// character other than a space or a digit follows it (so `$100` is a price), and closes one when
// a character other than a space is before it and no digit follows it. `$$` stands for a formula
// on lines of its own. The renderer leaves a placeholder that carries the TeX and shows it as
// the source; the page typesets it when KaTeX is there (components/math.ts).
function mathPlaceholder(tex: string, display: boolean): string {
  const source = tex.trim();
  return `<span class="math-tex${display ? " math-tex--display" : ""}"${display ? ' data-display="1"' : ""} data-tex="${escapeHtml(source)}">${escapeHtml(source)}</span>`;
}
// On its own lines: `$$` at the start of a line. Not after an indent: marked clips a paragraph
// at where a block may begin, and the rest of a line (「看 $$x$$」) then begins with a space —
// it would have been cut into three blocks.
const MATH_BLOCK = /^\$\$([\s\S]+?)\$\$/;
const MATH_DISPLAY_INLINE = /^\$\$(?!\s)([^$\n]+?)(?<!\s)\$\$/;
const MATH_INLINE = /^\$(?![\s\d])([^$\n]+?)(?<!\s)\$(?!\d)/;
const DOLLARS_ON_NEXT_LINE = /\n\$\$/;

type MathToken = { type: string; raw: string; tex: string };

const mathExtensions = [
  {
    name: "math",
    level: "block",
    start(src: string) {
      return markdownFeatures.math ? src.search(DOLLARS_ON_NEXT_LINE) : -1;
    },
    tokenizer(src: string) {
      if (!markdownFeatures.math) {
        return undefined;
      }
      const match = MATH_BLOCK.exec(src);
      return match ? { type: "math", raw: match[0], tex: match[1] } : undefined;
    },
    renderer(token: MathToken) {
      return `${mathPlaceholder(token.tex, true)}\n`;
    },
  },
  {
    name: "mathDisplay",
    level: "inline",
    start(src: string) {
      return markdownFeatures.math ? src.indexOf("$$") : -1;
    },
    tokenizer(src: string) {
      if (!markdownFeatures.math) {
        return undefined;
      }
      const match = MATH_DISPLAY_INLINE.exec(src);
      return match ? { type: "mathDisplay", raw: match[0], tex: match[1] } : undefined;
    },
    renderer(token: MathToken) {
      return mathPlaceholder(token.tex, true);
    },
  },
  {
    name: "mathInline",
    level: "inline",
    start(src: string) {
      return markdownFeatures.math ? src.indexOf("$") : -1;
    },
    tokenizer(src: string) {
      if (!markdownFeatures.math) {
        return undefined;
      }
      const match = MATH_INLINE.exec(src);
      return match ? { type: "mathInline", raw: match[0], tex: match[1] } : undefined;
    },
    renderer(token: MathToken) {
      return mathPlaceholder(token.tex, false);
    },
  },
] as unknown as import("marked").TokenizerAndRendererExtension[];

marked.use({
  extensions: [
    cjkAutoLinkExtension as unknown as import("marked").TokenizerAndRendererExtension,
    ...mathExtensions,
  ],
});

/** A reply shown finished, whole: one HTML string, cached by its text. */
export function toSanitizedMarkdownHtml(markdown: string): string {
  const input = markdown.trim();
  if (!input) {
    return "";
  }
  installHooks();
  const key = `${lookOf()}\u0000${input}`;
  if (input.length <= MARKDOWN_CACHE_MAX_CHARS) {
    const cached = getCachedMarkdown(key);
    if (cached !== null) {
      return cached;
    }
  }
  const truncated = truncateText(input, MARKDOWN_CHAR_LIMIT);
  const suffix = truncated.truncated
    ? `\n\n${t("markdown.truncated", {
        total: String(truncated.total),
        shown: String(truncated.text.length),
      })}`
    : "";
  const body = `${truncated.text}${suffix}`;
  let sanitized: string;
  if (truncated.text.length > MARKDOWN_PARSE_LIMIT) {
    // Large plain-text replies should stay readable without inheriting the
    // capped code-block chrome, while still preserving whitespace for logs
    // and other structured text that commonly trips the parse guard.
    sanitized = toSanitizedPlainTextHtml(body);
  } else {
    sanitized = withTableBoxes(DOMPurify.sanitize(parseMarked(body, false), sanitizeOptionsOf()));
  }
  if (input.length <= MARKDOWN_CACHE_MAX_CHARS) {
    setCachedMarkdown(key, sanitized);
  }
  return sanitized;
}

/** The class of the box a table is typeset in (design.css; MarkdownView marks where it is scrolled). */
export const TABLE_BOX_CLASS = "md-table";

/**
 * Every table in sanitized HTML, in its own box. The table itself is the scroll box on a narrow
 * phone (design.css); the box around it is what says which way more of it lies — an edge a
 * phone's hidden scrollbar never showed (2026-12-29). Run on HTML that is already sanitized:
 * by then `<table` is a table or nothing, so the constant wrapper is all this adds.
 */
export function withTableBoxes(html: string): string {
  if (!html.includes("<table")) {
    return html;
  }
  return html.replace(
    /<table>([\s\S]*?)<\/table>/g,
    `<div class="${TABLE_BOX_CLASS}"><table>$1</table></div>`,
  );
}

/** A text shown as it is written, with its line breaks — the look of a reply too long to typeset. */
export function toSanitizedPlainTextHtml(value: string): string {
  installHooks();
  return DOMPurify.sanitize(
    renderEscapedPlainTextHtml(value.replace(/\r\n?/g, "\n")),
    sanitizeOptionsOf(),
  );
}

// One block of a reply, as `splitMarkdownBlocks` cuts it.
export interface MarkdownBlock {
  /** The block's own source. */
  raw: string;
  /** Where it starts in the reply. */
  start: number;
  /** marked's name for it: `paragraph`, `code`, `list`, `heading`, `table`, `blockquote`… */
  type: string;
  /** The link definitions written above it in the reply, which a `[name]` in it reads. */
  defs: string;
}

/**
 * Where a reply's blocks are: the top-level blocks marked reads — each one its own source, from
 * where it starts in the reply — with the blank lines between them left out. `tailOpen` says the
 * reply stopped inside its last block (a paragraph, a fence still being written): a block a blank
 * line closed is done, whatever comes next.
 */
/** The last cut made, for the one that follows it while the reply grows. */
let lastCut: { text: string; blocks: MarkdownBlock[] } | null = null;

export function splitMarkdownBlocks(text: string): { blocks: MarkdownBlock[]; tailOpen: boolean } {
  let tokens: Token[];
  try {
    // The instance's defaults carry the extensions (the formula blocks; `getDefaults()` is the
    // library's blank set): the cuts must be where the renderer's own parse reads its blocks,
    // or a block would be typeset as another's text.
    tokens = marked.Lexer.lex(text, {
      ...marked.defaults,
      gfm: true,
      breaks: true,
    }) as Token[];
  } catch {
    return {
      blocks: text.trim() ? [{ raw: text, start: 0, type: "paragraph", defs: "" }] : [],
      tailOpen: true,
    };
  }
  // A reply streams by growing: the blocks it already had are the same objects again, so the
  // page does not typeset a block a second time (components/MarkdownView.tsx).
  const before = lastCut && text.startsWith(lastCut.text) ? lastCut.blocks : [];
  const blocks: MarkdownBlock[] = [];
  let start = 0;
  let defs = "";
  let kept = 0;
  for (const token of tokens) {
    if (token.type === "def") {
      defs += token.raw;
    } else if (token.type !== "space") {
      const same = before[kept];
      blocks.push(
        same &&
          same.start === start &&
          same.raw === token.raw &&
          same.type === token.type &&
          same.defs === defs
          ? same
          : { raw: token.raw, start, type: token.type, defs },
      );
      kept += 1;
    }
    start += token.raw.length;
  }
  if (start !== text.length) {
    // The cut did not come back whole: the reply is one block, as before.
    return { blocks: [{ raw: text, start: 0, type: "paragraph", defs: "" }], tailOpen: true };
  }
  lastCut = { text, blocks };
  const last = tokens.at(-1)?.type;
  return { blocks, tailOpen: blocks.length > 0 && last !== "space" };
}

/**
 * One block as HTML. While it is the block a reply is still streaming into (`live`), a mark the
 * stream stopped in the middle of is closed for it, and a JSON block lies open — to fold under
 * the reader's eyes midway through would be a jump.
 */
export function renderMarkdownBlockHtml(
  block: MarkdownBlock,
  options: { live?: boolean } = {},
): string {
  installHooks();
  const live = options.live === true;
  let source = block.raw;
  if (live && markdownFeatures.completeTail && block.type !== "code" && block.type !== "html") {
    source = completeTrailingMarks(source);
  }
  return withTableBoxes(
    DOMPurify.sanitize(parseMarked(block.defs + source, live), sanitizeOptionsOf()),
  );
}

/**
 * What a long page typesets. A reply is typeset block by block up to the parse limit (what the
 * whole-text renderer would take); the rest is shown as written until the reader asks for it.
 * Past the character limit a reply is cut, and the plan says by how much.
 */
export function splitReply(markdown: string): {
  blocks: MarkdownBlock[];
  /** The part not typeset, from where the last typeset block ends; `null` when all of it is. */
  rest: string | null;
  truncated: { total: number; shown: number } | null;
  /** Whether the reply's last block is still open (`splitMarkdownBlocks`). */
  tailOpen: boolean;
} {
  const input = markdown.replace(/^\s+/, "");
  const truncated =
    input.length > MARKDOWN_CHAR_LIMIT ? { total: input.length, shown: MARKDOWN_CHAR_LIMIT } : null;
  const text = truncated ? input.slice(0, MARKDOWN_CHAR_LIMIT) : input;
  const { blocks, tailOpen } = splitMarkdownBlocks(text);
  const typeset: MarkdownBlock[] = [];
  let used = 0;
  for (const block of blocks) {
    if (used + block.raw.length > MARKDOWN_PARSE_LIMIT) {
      break;
    }
    used += block.raw.length;
    typeset.push(block);
  }
  if (typeset.length === blocks.length) {
    return { blocks: typeset, rest: null, truncated, tailOpen };
  }
  const last = typeset.at(-1);
  const from = last ? last.start + last.raw.length : 0;
  return { blocks: typeset, rest: text.slice(from), truncated, tailOpen: false };
}

const MARK_SPACE = /\s/;
const MARK_PUNCTUATION = /[\p{P}\p{S}]/u;
const MARK_ASCII_WORD = /[A-Za-z0-9]/;
const MARK_LETTER = /\p{L}/u;

/** A delimiter run can open emphasis when it is left-flanking (CommonMark). */
function canOpenAsterisk(prev: string, next: string): boolean {
  return (
    next !== "" &&
    !MARK_SPACE.test(next) &&
    (!MARK_PUNCTUATION.test(next) ||
      prev === "" ||
      MARK_SPACE.test(prev) ||
      MARK_PUNCTUATION.test(prev))
  );
}

/** …and close it when it is right-flanking. */
function canCloseAsterisk(prev: string, next: string): boolean {
  return (
    prev !== "" &&
    !MARK_SPACE.test(prev) &&
    (!MARK_PUNCTUATION.test(prev) ||
      next === "" ||
      MARK_SPACE.test(next) ||
      MARK_PUNCTUATION.test(next))
  );
}

/** The run of one character at `at` (`**`, `` `` ``, `~~~`). */
function runAt(text: string, at: number): string {
  let end = at + 1;
  while (text[end] === text[at]) {
    end += 1;
  }
  return text.slice(at, end);
}

/**
 * The end of a block a reply stopped in the middle of, with the mark it stopped in closed for
 * the screen: `**重点` shows bold at once instead of asterisks until the closing ones come.
 *
 * Only a mark that could be one is closed — by the rules markdown reads emphasis by — so the
 * asterisks of a path (`src/**` before `/x`), of a sum (`2**3`), a glob (`*.ts`) and an apostrophe stay
 * the words they are. A code span or a link the stream stopped inside is closed too, the later
 * one first. The reply's own text is not changed: this is what the screen shows while it
 * streams (`renderMarkdownBlockHtml`, live).
 */
export function completeTrailingMarks(text: string): string {
  const trailing = text.match(/\s+$/)?.[0] ?? "";
  const body = trailing ? text.slice(0, text.length - trailing.length) : text;
  /** The marks waiting for their end, in the order they opened. */
  const openers: string[] = [];
  /** Where the link whose `)` has not come opened its address (`](`); -1 when none is open. */
  let linkFrom = -1;
  /** The dollars of a formula whose closing ones have not come: `$` or `$$`. */
  let mathOpen = "";
  let bracket = -1;
  let index = 0;
  while (index < body.length) {
    const ch = body[index] as string;
    if (linkFrom >= 0) {
      // Inside a link's address: nothing counts until its bracket or the line ends it.
      if (ch === ")" || ch === "\n") {
        linkFrom = -1;
      }
      index += 1;
      continue;
    }
    if (ch === "\\") {
      index += 2;
      continue;
    }
    if (ch === "`") {
      const run = runAt(body, index);
      let cursor = index + run.length;
      let closed = false;
      while (cursor < body.length) {
        if (body[cursor] === "`") {
          const candidate = runAt(body, cursor);
          if (candidate.length === run.length) {
            closed = true;
            break;
          }
          cursor += candidate.length;
        } else {
          cursor += 1;
        }
      }
      if (!closed) {
        // Still inside it: the rest is code, and no mark in it is a mark.
        openers.push(run);
        break;
      }
      index = cursor + run.length;
      continue;
    }
    if (ch === "[") {
      bracket = index;
      index += 1;
      continue;
    }
    if (ch === "]" && body[index + 1] === "(") {
      linkFrom = bracket;
      index += 2;
      continue;
    }
    if (ch === "$") {
      const run = runAt(body, index);
      if (run.length <= 2) {
        const prev = index > 0 ? (body[index - 1] as string) : "";
        const next = body[index + run.length] ?? "";
        // Read the way the tokenizer reads a formula: a price's dollars are no formula's.
        const digit = run === "$" && /^[0-9]$/.test(next);
        if (mathOpen === "") {
          if (next !== "" && !MARK_SPACE.test(next) && !digit) {
            mathOpen = run;
          }
        } else if (run === mathOpen && prev !== "" && !MARK_SPACE.test(prev) && !digit) {
          mathOpen = "";
        }
        index += run.length;
        continue;
      }
    }
    if (ch === "*" || ch === "~") {
      const run = runAt(body, index);
      const prev = index > 0 ? (body[index - 1] as string) : "";
      const next = body[index + run.length] ?? "";
      if (ch === "*" && run.length <= 2) {
        let opens = canOpenAsterisk(prev, next);
        if (run.length === 2) {
          // A path's asterisks touch a slash; a sum's stand between two numbers or letters.
          opens =
            opens &&
            (prev === "" || !"/\\".includes(prev)) &&
            (next === "" || !"/\\".includes(next)) &&
            !(MARK_ASCII_WORD.test(prev) && MARK_ASCII_WORD.test(next));
        } else {
          // One asterisk opens italics before a letter only: `*.ts` and `2*3` are words' own.
          // And not straight after a letter or a digit of a word (2026-12-27): `a*b` had a star
          // added to it while it streamed, and the b went italics until the next letter came.
          opens = opens && MARK_LETTER.test(next) && !(prev !== "" && MARK_ASCII_WORD.test(prev));
        }
        if (canCloseAsterisk(prev, next) && openers.at(-1) === run) {
          openers.pop();
        } else if (opens) {
          openers.push(run);
        }
      } else if (ch === "~" && run.length === 2) {
        if (prev !== "" && !MARK_SPACE.test(prev) && openers.at(-1) === run) {
          openers.pop();
        } else if (next !== "" && !MARK_SPACE.test(next)) {
          openers.push(run);
        }
      }
      index += run.length;
      continue;
    }
    index += 1;
  }
  let done = body;
  if (linkFrom >= 0) {
    done += ")";
  }
  if (mathOpen !== "") {
    done += mathOpen;
  } else if (linkFrom < 0 && !openers.at(-1)?.startsWith("`")) {
    // A small tag the stream stopped inside (`面积 a<sup`) is closed as the tag it will be —
    // `&lt;sup` on the screen for a frame reads as a typo. A `<` that could be another tag's,
    // or a comparison (`x<n`), is left as written: that is what it will be.
    const partial = /<([a-zA-Z][a-zA-Z0-9-]*)(?:\s[^<>]*)?$/.exec(done);
    const name = partial?.[1]?.toLowerCase();
    const whole = name ? SMALL_TAGS.find((tag) => tag.startsWith(name)) : undefined;
    if (name && whole) {
      done += `${whole.slice(name.length)}>`;
    }
  }
  for (const opener of openers.toReversed()) {
    done += opener;
  }
  return done + trailing;
}

function parseMarked(text: string, live: boolean): string {
  try {
    return marked.parse(text, {
      renderer: createRenderer(live),
      gfm: true,
      breaks: true,
    }) as string;
  } catch (err) {
    // Fall back to escaped plain text when marked.parse() throws (e.g.
    // infinite recursion on pathological markdown patterns — #36213).
    console.warn("[markdown] marked.parse failed, falling back to plain text:", err);
    return `<pre class="code-block">${escapeHtml(text)}</pre>`;
  }
}

// Prevent raw HTML in chat messages from being rendered as formatted HTML.
// Display it as escaped text so users see the literal markup.
// Security is handled by DOMPurify, but rendering pasted HTML (e.g. error
// pages) as formatted output is confusing UX (#13937). The small tags are the
// exception (`smallTagOf`): they are markup a bot means, not a page pasted in.
function createRenderer(live: boolean): import("marked").Renderer {
  const renderer = new marked.Renderer();
  renderer.html = ({ text }: { text: string }) => smallTagOf(text) ?? escapeHtml(text);
  // A picture shows only when it comes from here (operator 2026-12-27: the page fetches nothing
  // from the web on a reply's word). One from the web is its words as a link — the reader's own
  // step — and a file on this machine is its path.
  renderer.image = (token: { href?: string | null; text?: string | null }) => {
    const label = normalizeMarkdownImageLabel(token.text);
    const href = token.href?.trim() ?? "";
    const target = targetOf(href);
    if (target === "inline" || (markdownFeatures.images && target === "own")) {
      return `<img class="markdown-inline-image" src="${escapeHtml(href)}" alt="${escapeHtml(label)}">`;
    }
    if (!markdownFeatures.images) {
      return escapeHtml(label);
    }
    if (target === "web") {
      return `<a class="markdown-image-link" href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener" title="${escapeHtml(t("markdown.imageLink"))}">${escapeHtml(label)}</a>`;
    }
    if (target === "file") {
      return localFileHtml(escapeHtml(label), pathOf(href));
    }
    return escapeHtml(label);
  };
  // A link, as marked writes it — written out here (not borrowed off the renderer, which a
  // checker reads as a method torn from its object) because of one case: a link to a file on
  // this machine is not a link. The filter would take its href off, leaving the words alone and
  // the path gone; so it is the words, and the path beside them.
  renderer.link = function (this: Renderer, token: Tokens.Link) {
    const words = this.parser.parseInline(token.tokens);
    const href = token.href ?? "";
    if (markdownFeatures.images && targetOf(href) === "file") {
      return localFileHtml(words, pathOf(href));
    }
    let address: string | null;
    try {
      address = encodeURI(href).replace(/%25/g, "%");
    } catch {
      // An address encodeURI cannot take (a lone surrogate): the words alone, as marked does.
      return words;
    }
    const title = token.title ? ` title="${escapeHtml(token.title)}"` : "";
    return `<a href="${escapeHtml(address)}"${title}>${words}</a>`;
  };
  renderer.code = ({ text, lang, escaped }: { text: string; lang?: string; escaped?: boolean }) =>
    renderCodeBlock(text, lang, escaped === true, live);
  return renderer;
}

function normalizeMarkdownImageLabel(text?: string | null): string {
  const trimmed = text?.trim();
  return trimmed ? trimmed : "image";
}

/** The code's own words, the coloured spans wrapped. */
function colourCode(code: string, lang: string): string {
  if (!markdownFeatures.highlight) {
    return escapeHtml(code);
  }
  let html = "";
  let at = 0;
  for (const { start, end, cls } of highlightCode(code, lang)) {
    html +=
      escapeHtml(code.slice(at, start)) +
      `<span class="${cls}">${escapeHtml(code.slice(start, end))}</span>`;
    at = end;
  }
  return html + escapeHtml(code.slice(at));
}

/** The copy button of a code block: its words for assistive tech are said in the page's
 *  language (the stylesheet draws the icon and hides the words). */
function copyButtonOf(text: string): string {
  const attrSafe = text
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<button type="button" class="code-block-copy" data-code="${attrSafe}" aria-label="${escapeHtml(t("markdown.copyCode"))}"><span class="code-block-copy__idle">${escapeHtml(t("system.copy"))}</span><span class="code-block-copy__done">${escapeHtml(t("markdown.copied"))}</span></button>`;
}

function renderCodeBlock(
  text: string,
  lang: string | undefined,
  escaped: boolean,
  live: boolean,
): string {
  const langClass = lang ? ` class="language-${escapeHtml(lang)}"` : "";
  const trimmed = text.trim();
  const isJson =
    lang === "json" ||
    (!lang &&
      ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))));
  const safeText = escaped ? text : colourCode(text, lang ?? (isJson ? "json" : ""));
  const codeBlock = `<pre><code${langClass}>${safeText}</code></pre>`;
  const copyBtn = copyButtonOf(text);

  if (isJson) {
    // The lines the block has, not the newline its last one ends with.
    const lineCount = text.replace(/\n$/, "").split("\n").length;
    const lines =
      lineCount > 1
        ? `<span class="code-block-lines">${escapeHtml(t("markdown.jsonLines", { n: String(lineCount) }))}</span>`
        : "";
    // A short block lies open: a three-line object behind a click hid more than it saved (found
    // 2026-12-27, reading a reply as its reader does). While it streams it lies open whatever its
    // length.
    const open =
      live || (markdownFeatures.jsonOpenLines > 0 && lineCount <= markdownFeatures.jsonOpenLines);
    // One header only (2026-12-27): the fold's own bar is the block's header. Before, a
    // 「JSON · 6 lines」 bar stood over a second header with the language and the copy button —
    // two bars over a block that lies open by default.
    return `<details${open ? ' open=""' : ""} class="json-collapse"><summary><span class="code-block-lang">${escapeHtml(lang ?? "json")}</span>${lines}${copyBtn}</summary>${codeBlock}</details>`;
  }

  const langLabel = lang ? `<span class="code-block-lang">${escapeHtml(lang)}</span>` : "";
  const header = `<div class="code-block-header">${langLabel}${copyBtn}</div>`;
  return `<div class="code-block-wrapper">${header}${codeBlock}</div>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderEscapedPlainTextHtml(value: string): string {
  return `<div class="markdown-plain-text-fallback">${escapeHtml(value)}</div>`;
}

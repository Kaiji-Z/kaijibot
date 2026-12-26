// What a bot says, as HTML. It started as a verbatim copy of the old UI's ui/src/ui/markdown.ts
// (2026-12-20, T2.3; that UI is gone from the repo). Since 2026-12-27 a reply is typeset a block
// at a time: `splitMarkdownBlocks` cuts it where marked would, `renderMarkdownBlockHtml` typesets
// one block, and components/MarkdownView.tsx keeps the blocks that are done while the rest
// streams — before, every frame of the stream wrote the whole bubble again. A reply shown
// finished is still one call: `toSanitizedMarkdownHtml`.

import DOMPurify from "dompurify";
import { marked, type Token } from "marked";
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
} = {
  blocks: true,
  completeTail: true,
  highlight: true,
  taskCheckboxes: true,
  jsonOpenLines: 10,
};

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
];

/** What the filter lets through. The one `input` a reply may hold is marked's own task-list
 *  checkbox (the hook below takes off any other); a reply's raw HTML is escaped before this. */
function sanitizeOptionsOf(): {
  ALLOWED_TAGS: string[];
  ALLOWED_ATTR: string[];
  ADD_DATA_URI_TAGS: string[];
} {
  const checkboxes = markdownFeatures.taskCheckboxes;
  return {
    ALLOWED_TAGS: checkboxes ? [...allowedTags, "input"] : allowedTags,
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
const markdownCache = new Map<string, string>();
const TAIL_LINK_BLUR_CLASS = "chat-link-tail-blur";
const TRAILING_CJK_TAIL_RE = /([\u4E00-\u9FFF\u3000-\u303F\uFF01-\uFF5E\s]+)$/;

/** Which look the switches hold: the cache keeps one copy of a text for each. */
const lookOf = () =>
  `${markdownFeatures.highlight ? 1 : 0}${markdownFeatures.taskCheckboxes ? 1 : 0}${markdownFeatures.jsonOpenLines}`;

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

marked.use({
  extensions: [cjkAutoLinkExtension as unknown as import("marked").TokenizerAndRendererExtension],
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
    ? `\n\n… truncated (${truncated.total} chars, showing first ${truncated.text.length}).`
    : "";
  const body = `${truncated.text}${suffix}`;
  let sanitized: string;
  if (truncated.text.length > MARKDOWN_PARSE_LIMIT) {
    // Large plain-text replies should stay readable without inheriting the
    // capped code-block chrome, while still preserving whitespace for logs
    // and other structured text that commonly trips the parse guard.
    sanitized = toSanitizedPlainTextHtml(body);
  } else {
    sanitized = DOMPurify.sanitize(parseMarked(body, false), sanitizeOptionsOf());
  }
  if (input.length <= MARKDOWN_CACHE_MAX_CHARS) {
    setCachedMarkdown(key, sanitized);
  }
  return sanitized;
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
    tokens = marked.Lexer.lex(text, { gfm: true, breaks: true }) as Token[];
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
  return DOMPurify.sanitize(parseMarked(block.defs + source, live), sanitizeOptionsOf());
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
          opens = opens && MARK_LETTER.test(next);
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
// pages) as formatted output is confusing UX (#13937).
function createRenderer(live: boolean): import("marked").Renderer {
  const renderer = new marked.Renderer();
  renderer.html = ({ text }: { text: string }) => escapeHtml(text);
  renderer.image = (token: { href?: string | null; text?: string | null }) => {
    const label = normalizeMarkdownImageLabel(token.text);
    const href = token.href?.trim() ?? "";
    if (!INLINE_DATA_IMAGE_RE.test(href)) {
      return escapeHtml(label);
    }
    return `<img class="markdown-inline-image" src="${escapeHtml(href)}" alt="${escapeHtml(label)}">`;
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
  const langLabel = lang ? `<span class="code-block-lang">${escapeHtml(lang)}</span>` : "";
  const attrSafe = text
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const copyBtn = `<button type="button" class="code-block-copy" data-code="${attrSafe}" aria-label="Copy code"><span class="code-block-copy__idle">Copy</span><span class="code-block-copy__done">Copied!</span></button>`;
  const header = `<div class="code-block-header">${langLabel}${copyBtn}</div>`;

  if (isJson) {
    // The lines the block has, not the newline its last one ends with.
    const lineCount = text.replace(/\n$/, "").split("\n").length;
    const label = lineCount > 1 ? `JSON &middot; ${lineCount} lines` : "JSON";
    // A short block lies open: a three-line object behind a click hid more than it saved (found
    // 2026-12-27, reading a reply as its reader does). While it streams it lies open whatever its
    // length.
    const open =
      live || (markdownFeatures.jsonOpenLines > 0 && lineCount <= markdownFeatures.jsonOpenLines);
    return `<details${open ? ' open=""' : ""} class="json-collapse"><summary>${label}</summary><div class="code-block-wrapper">${header}${codeBlock}</div></details>`;
  }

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

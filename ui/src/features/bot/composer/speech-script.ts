// What a reply says aloud (2026-12-27). The reader pressed 朗读 on a reply written in markdown,
// and the voice got the reply as written minus its fenced code: it read the hashes of a heading,
// the stars of bold, the dashes of a list, the bars of a table, and a link's address after its
// words. Here the marks come off and the words stay — one block a line, a table a row at a time.
// Code is not read (a fence is cut whole, closed or still being written); a word in backticks is.

import { i18n } from "../../../i18n/index.ts";

export const speechScriptFeatures = {
  /** The marks come off; off, only the fenced code is cut — as before 2026-12-27. */
  tidy: true,
};

/** A fence, closed or still being written (then it runs to the end of the text). */
const FENCE = /```[\s\S]*?(?:```|$)/g;

/** What is said between a table row's cells. */
function cellSeparator(): string {
  return i18n.getLocale() === "zh-CN" ? "，" : ", ";
}

/** A line that is not read at all (a table's alignment row). */
const NOT_READ = null;

/**
 * A line with its marks off; a table row as its cells; a rule as a pause (an empty line).
 * Emphasis opens only outside a word — `2*3*4` keeps its stars — and never off an escaped mark.
 */
function speakLineOf(raw: string): string | typeof NOT_READ {
  const line = raw.trim();
  if (line.startsWith("|") && line.endsWith("|")) {
    const cells = line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());
    // The row of dashes under a table's header says how the columns line up: nothing to read,
    // and no pause either — the rows stay together.
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) {
      return NOT_READ;
    }
    return cells.filter(Boolean).join(cellSeparator());
  }
  return line
    .replace(/^\s{0,3}#{1,6}\s+(.*?)\s*#*$/, "$1")
    .replace(/^(?:>\s?)+/, "")
    .replace(/^\[\^[^\]]+\]:\s*/, "")
    .replace(/^(?:[-*+]|\d{1,9}[.)])\s+\[[ xX]\]\s+/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\s{0,3}(?:([-*_])\s*){3,}$/, "")
    .replace(/\[\^[^\]]*\]/g, "")
    .replace(/(?<![\w\\])(\*\*|__)(?=\S)([\s\S]*?\S)(?<!\\)\1/g, "$2")
    .replace(/(?<![\w\\])(\*|_)(?=\S)([\s\S]*?\S)(?<!\\)\1/g, "$2")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/(`+)([\s\S]+?)\1/g, "$2")
    .replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, "$1");
}

/** A heading's underline (=== or --- right under its words) is not read; blank lines do not pile up. */
function settle(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const previous = out.at(-1);
    if (previous && /^(?:=+|-+)$/.test(line)) {
      continue;
    }
    if (line === "" && previous === "") {
      continue;
    }
    out.push(line);
  }
  return out;
}

/** The words of a reply, as a voice reads them. */
export function speechScriptOf(markdown: string): string {
  const unfenced = markdown.replace(FENCE, "");
  if (!speechScriptFeatures.tidy) {
    return unfenced.trim();
  }
  const unmarked = unfenced
    .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script>|$)/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?(?:<\/style>|$)/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    // A picture is its caption; a link is its words.
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // A formula is read as its TeX; the voice makes of it what it can.
    .replace(/\$\$([^$]+?)\$\$/g, "$1")
    .replace(/\$(?![\s\d])([^$\n]+?)(?<!\s)\$(?!\d)/g, "$1");
  const lines = unmarked
    .split("\n")
    .map(speakLineOf)
    .filter((line): line is string => line !== NOT_READ);
  return settle(lines).join("\n").trim();
}

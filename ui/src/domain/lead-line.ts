// What a reply says first. A code fence or a blank line opens nothing: the cards, the lists and
// the event wall skip them, so a reply that starts with a fenced block shows its first sentence
// after it — or, when it is only code, its first line of code (a card used to read 「```」).

/** The reply's lines that carry something, fences and blank lines left out. */
export function spokenLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("```") && !line.startsWith("~~~"));
}

/** The first of those lines. A reply that is only a fence keeps its first raw line: the event
 *  wall's row says that rather than nothing (pinned by its own test since R38). */
export function leadLineOf(text: string): string {
  return spokenLines(text)[0] ?? text.split("\n", 1)[0]?.trim() ?? "";
}

/**
 * A message's words without the marks a one-line preview cannot carry: bold, strike-through and
 * code marks, a link's or an image's target, a heading's or a quote's opening. A preview is a
 * message as written (a bot's line read 「**结论：9.9 更大。**」 on three lists, live
 * 2026-12-22); it should say what was said. The paired marks come off only the way markdown
 * reads them — an opening one after nothing or a space, a closing one before nothing or a
 * punctuation — so a path glob's double asterisks stay whole; single `*` and `_` are words'
 * own and stay. Code fences are not touched here (spokenLines skips them).
 */
const PAIRED_MARK =
  /(^|[\s(（【>「"“])(\*\*|__|~~)(?=\S)([\s\S]*?)(?<=\S)\2(?=$|[\s,.;:，。；：、)）】!?！？)」"”])/g;

export function plainMarks(text: string): string {
  return text
    .replace(PAIRED_MARK, "$1$3")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .trim();
}

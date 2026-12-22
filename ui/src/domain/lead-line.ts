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

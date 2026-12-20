// Handoff recognition for the UI (spec §8.5): the fixed first-line markers are the contract —
// a timeline message that starts with 【转交】 or [Handoff] renders as a "来自 A 的转交" card.

/** The first line starts with 【转交】 or [Handoff] (mirrors the gateway's isHandoffBrief). */
export function isHandoffBriefText(text: string): boolean {
  const firstLine = text.split("\n", 1)[0] ?? "";
  const trimmed = firstLine.trimStart();
  return trimmed.startsWith("【转交】") || trimmed.startsWith("[Handoff]");
}

/** The handing bot's display name parsed from the marker line (「A」 / "A"), when present. */
export function handoffFromName(text: string): string | null {
  const firstLine = text.split("\n", 1)[0] ?? "";
  const zh = firstLine.match(/来自 bot「([^」]+)」/);
  if (zh?.[1]) {
    return zh[1];
  }
  const en = firstLine.match(/handed over by bot "([^"]+)"/i);
  return en?.[1] ?? null;
}

/** The brief's body: everything after the marker line, the optional 原话 line and the blank. */
export function handoffBodyText(text: string): string {
  const lines = text.split("\n");
  let index = 0;
  if (isHandoffBriefText(text)) {
    index = 1;
  }
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "" || line.startsWith("原话：") || line.startsWith("Quoted: ")) {
      index += 1;
      continue;
    }
    break;
  }
  return lines.slice(index).join("\n").trim();
}

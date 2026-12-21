// Handoff recognition for the UI (spec §8.5): the fixed 【转交】 / [Handoff] marker line is the
// contract — a timeline message that carries it renders as a "来自 A 的转交" card. 交给总管
// puts the dispatch line above the marker (§7.6), so the marker is then on line 2.

/** The dispatch line the gateway puts first when the user hands something to the coordinator. */
const COORDINATOR_LINES: ReadonlySet<string> = new Set([
  "请由你来分派这件事。",
  "Please dispatch this task.",
]);

function isMarkerLine(line: string | undefined): boolean {
  const trimmed = (line ?? "").trimStart();
  return trimmed.startsWith("【转交】") || trimmed.startsWith("[Handoff]");
}

/** The index of the marker line — 0, or 1 under the coordinator's dispatch line; -1 when the
 *  text is not a handoff brief. */
function markerLineIndex(text: string): number {
  const lines = text.split("\n");
  if (isMarkerLine(lines[0])) {
    return 0;
  }
  if (COORDINATOR_LINES.has((lines[0] ?? "").trim()) && isMarkerLine(lines[1])) {
    return 1;
  }
  return -1;
}

/** The first line starts with 【转交】 or [Handoff], or the coordinator line sits above it
 *  (mirrors the gateway's isHandoffBrief). */
export function isHandoffBriefText(text: string): boolean {
  return markerLineIndex(text) >= 0;
}

/** The handing bot's display name parsed from the marker line (「A」 / "A"), when present. */
export function handoffFromName(text: string): string | null {
  const markerLine = text.split("\n")[markerLineIndex(text)] ?? "";
  const zh = markerLine.match(/来自 bot「([^」]+)」/);
  if (zh?.[1]) {
    return zh[1];
  }
  const en = markerLine.match(/handed over by bot "([^"]+)"/i);
  return en?.[1] ?? null;
}

/** The brief's body: everything after the marker line, the optional 原话 line and the blank. */
export function handoffBodyText(text: string): string {
  const lines = text.split("\n");
  const marker = markerLineIndex(text);
  let index = marker >= 0 ? marker + 1 : 0;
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

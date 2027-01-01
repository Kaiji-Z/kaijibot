/**
 * The context KaijiBot writes in front of the user's words in the turn it stores for the model
 * (`withContextPrefix` in `auto-reply/reply/get-reply-run.ts`). The cognitive layer's mode
 * section rides there on every turn, with the corrections it picked for the message; under
 * `agents.defaults.loop.stableSystemPrompt` the sections that change from turn to turn follow
 * the mode (the user's profile, interaction guidance, the handshake, skill evolution, the
 * first-turn onboarding), and a bare reset carries its recalled memory in front of the prompt
 * it sends instead.
 *
 * That text is for the model. A person reading the conversation — the Control UI, the TUI, the
 * CLI — must see only what the user typed, so the surfaces that show a stored turn take the
 * context back off with `stripPerTurnContext`.
 *
 * The turn is cut at a paragraph that opens with a heading from the list and again at the
 * first paragraph after it that opens with anything else. The mode section is what tells the
 * context from the user's words: a turn that carries context always carries the mode, so the
 * cut needs no guess about where a section with blank lines of its own ends. A heading of the
 * user's own — their notes, a document they pasted — stands without the mode behind it and
 * stays. `per-turn-context.test.ts` builds the real sections and holds the list to them.
 *
 * Two blocks travel without the mode behind them and say where they end by themselves: the
 * recalled memory a bare reset carries, closed by its rule, and the conversation a turn hands
 * to a vendor's agent when the conversation moves there (`handover-excerpt.ts`), one block
 * with no blank line in it — closed by the first one.
 *
 * One more line is the model's: the note the reply path writes in front of the user's next
 * words after they stopped a run (`ABORTED_RUN_NOTE`). It stands ahead of everything else in
 * the turn and is taken off by its own `stripAbortedRunNote` — `stripPerTurnContext` leaves
 * what stands in front of the context where it is.
 */

const RECALLED_HEADING = "## Recalled Context";
const HANDOVER_HEADING = "## Conversation So Far";

const MODE_HEADINGS = [
  "## Current Mode: Task Execution",
  "## Current Mode: Thinking Partner",
  "## Current Mode: Hybrid",
  "## Current Mode: Proactive",
] as const;

const OTHER_HEADINGS = [
  RECALLED_HEADING,
  HANDOVER_HEADING,
  "## Known Corrections",
  "## User Cognitive Profile",
  "## Interaction Guidance",
  "## Continuity Handshake",
  "## Skill Evolution",
  "## Soul Preset Selection",
] as const;

/** Every heading a section of the per-turn context opens with. */
export const PER_TURN_CONTEXT_HEADINGS: readonly string[] = [...OTHER_HEADINGS, ...MODE_HEADINGS];

function isBlank(line: string | undefined): boolean {
  return line?.trim() === "";
}

/** The heading a paragraph opens with at `index`, or null when the line opens none. */
function headingAt(lines: string[], index: number): string | null {
  const line = lines[index];
  if (line === undefined || (index > 0 && !isBlank(lines[index - 1]))) {
    return null;
  }
  const heading = line.trim();
  return PER_TURN_CONTEXT_HEADINGS.includes(heading) ? heading : null;
}

function isModeHeading(heading: string): boolean {
  return (MODE_HEADINGS as readonly string[]).includes(heading);
}

/** The first blank line after the section that opens at `headingIndex`. */
function sectionEnd(lines: string[], headingIndex: number): number {
  let index = headingIndex + 1;
  while (index < lines.length && !isBlank(lines[index])) {
    index += 1;
  }
  return index;
}

function skipBlank(lines: string[], from: number): number {
  let index = from;
  while (index < lines.length && isBlank(lines[index])) {
    index += 1;
  }
  return index;
}

/** Where the recalled memory ends: the rule that closes it, or the end of the turn. */
function recalledEnd(lines: string[], from: number): number {
  for (let index = from; index < lines.length; index += 1) {
    if (lines[index]?.trim() === "---") {
      return index + 1;
    }
  }
  return lines.length;
}

/**
 * Removes the per-turn context from `text`, leaving what stood in front of it and the user's
 * words after it. Returns the same string when no context rides in front.
 */
export function stripPerTurnContext(text: string): string {
  if (!text.startsWith("## ") && !text.includes("\n## ")) {
    return text;
  }
  const lines = text.split("\n");

  let start = -1;
  for (let index = 0; index < lines.length && start === -1; index += 1) {
    if (headingAt(lines, index) !== null) {
      start = index;
    }
  }
  if (start === -1) {
    return text;
  }

  let modeIndex = -1;
  for (let index = start; index < lines.length && modeIndex === -1; index += 1) {
    const heading = headingAt(lines, index);
    if (heading !== null && isModeHeading(heading)) {
      modeIndex = index;
    }
  }

  let end: number;
  if (modeIndex === -1) {
    // Two blocks travel without the mode: the recalled memory (a bare reset sends its own
    // prompt), closed by its rule; the conversation handed to a vendor's agent, closed by the
    // first blank line — it has none of its own.
    const heading = lines[start]?.trim();
    if (heading === RECALLED_HEADING) {
      end = skipBlank(lines, recalledEnd(lines, start + 1));
    } else if (heading === HANDOVER_HEADING) {
      end = skipBlank(lines, sectionEnd(lines, start));
    } else {
      return text;
    }
  } else {
    // Everything up to the mode is the model's: the recalled memory, the corrections picked
    // for this message.
    end = skipBlank(lines, sectionEnd(lines, modeIndex));
    for (let heading = headingAt(lines, end); heading !== null; heading = headingAt(lines, end)) {
      end = skipBlank(lines, sectionEnd(lines, end));
    }
  }

  const before = lines.slice(0, start);
  while (before.length > 0 && isBlank(before[before.length - 1])) {
    before.pop();
  }
  const after = lines.slice(end);
  if (before.length === 0) {
    return after.join("\n");
  }
  if (after.length === 0) {
    return before.join("\n");
  }
  return [...before, "", ...after].join("\n");
}

/**
 * The note the reply path puts in front of the user's next words after they stopped a run —
 * a steer aborts the run in flight the same way (`applySessionHints` in
 * `auto-reply/reply/body.ts`). It is for the model, like the context under it, and it stands
 * ahead of everything else in the turn: the envelope, the context, the words. The strippers
 * anchor at the start of a text, so a surface that shows the turn takes it off first
 * (the gateway's `chat.history`, the Control UI; the Control UI showed the whole row as the
 * user's message, 2026-12-27).
 */
export const ABORTED_RUN_NOTE =
  "Note: The previous agent run was aborted by the user. Resume carefully or ask for clarification.";

const ABORTED_RUN_NOTE_RE = new RegExp(
  `^${ABORTED_RUN_NOTE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\r?\\n)+`,
);

/**
 * Takes the abort note off the front of a stored turn, the blank line after it too. Only the
 * gateway's own line, whole: words that merely open like it are the user's and stay.
 */
export function stripAbortedRunNote(text: string): string {
  return text.replace(ABORTED_RUN_NOTE_RE, "");
}

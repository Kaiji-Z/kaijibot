/**
 * A heartbeat/evolution turn is stored as ONE user row: the drained system events
 * (`drainFormattedSystemEvents`, one `System:`-prefixed line per sub-line, optionally
 * `System (untrusted):`) stand in front of the prompt body the heartbeat runner submits,
 * with the current-time line (`appendCronStyleCurrentTimeLine`) appended last. That text
 * is for the model — a person reading the conversation must not see it, on any surface.
 *
 * `splitDrainedSystemEvents` + `isInternalRunPrompt` judge the row; `stripSystemEventTurn`
 * is the display read of a stored user turn: `""` when the whole row is an internal run,
 * otherwise the row with the event block taken off (the user's own words, when real words
 * rode behind queued events).
 *
 * Only a row that OPENS with a stamped event line is judged. Everything else is a
 * person's message whatever it says, and comes back byte-for-byte (review 2026-12-25:
 * the first cut judged every user row, and hid one that began 「Read HEARTBEAT.md if it
 * exists 这句提示词是什么意思」).
 */

/** The first line of a drained block: the drain stamps the first sub-line of every event. */
const STAMPED_EVENT_LINE_RE = /^(?:System(?: \(untrusted\))?: \[[^\]\n]+\] )/;

/** Any event line of the block (each sub-line gets its own prefix). */
const SYSTEM_EVENT_LINE_RE = /^System(?: \(untrusted\))?: ?/;

/** The line `appendCronStyleCurrentTimeLine` appends to every heartbeat prompt body. */
const CURRENT_TIME_LINE_RE = /^Current time: /;

/**
 * First-line prefixes of the prompt bodies the heartbeat runner submits for system
 * events. Literal strings — UI code imports this module, so it cannot reach the builders
 * in `src/infra`; `src/shared/system-event-turn.test.ts` pins every opener against the
 * REAL builders so a wording edit cannot silently unhide the turns.
 */
export const RUN_PROMPT_OPENERS = [
  // Evolution (buildEvolutionEventPrompt, zh + en, relay + silent)
  "你收到了一个技能进化信号",
  "You received a skill evolution signal",
  "A skill evolution signal has been received",
  // Insight (buildInsightEventPrompt, zh + en)
  "一条主动洞察已生成",
  "A proactive insight has been generated",
  // Exec completion (buildExecEventPrompt)
  "An async command you ran earlier has completed.",
  // Cron (buildCronEventPrompt, both branches)
  "A scheduled cron event was triggered",
  "A scheduled reminder has been triggered",
  // Default heartbeat prompt (HEARTBEAT_PROMPT in auto-reply/heartbeat.ts)
  "Read HEARTBEAT.md if it exists",
  // HEARTBEAT.md periodic tasks (heartbeat-runner.ts; PERIODIC_TASKS_PROMPT_OPENER)
  "Run the following periodic tasks",
] as const;

export type SystemEventTurnSplit = {
  /** The `System:` event lines that open the text; `""` when the text does not open with them. */
  eventsBlock: string;
  /** Everything behind the block, leading blank lines dropped; the input itself when there is no block. */
  body: string;
};

/**
 * Takes the event block off a stored user turn — the run of event lines at the very top
 * (`prependEvents` puts it in front of everything). The first line must carry the drain's
 * stamp (`System: [time] …`): that is what tells the gateway's block from a `System:` line
 * a person wrote. A block that does not open the text (an attachment note or a thread
 * history rides ahead of it) is not recognized, and the row is left exactly as it was.
 */
export function splitDrainedSystemEvents(text: string): SystemEventTurnSplit {
  const lines = text.split("\n");
  if (!STAMPED_EVENT_LINE_RE.test(lines[0] ?? "")) {
    return { eventsBlock: "", body: text };
  }
  let end = 1;
  while (end < lines.length && SYSTEM_EVENT_LINE_RE.test(lines[end] ?? "")) {
    end += 1;
  }
  while (end < lines.length && (lines[end] ?? "").trim() === "") {
    end += 1;
  }
  return {
    eventsBlock: lines.slice(0, end).join("\n").trimEnd(),
    body: lines.slice(end).join("\n"),
  };
}

/**
 * Whether a turn's body (the text behind the event block) is a prompt the gateway wrote
 * for the model: the heartbeat/evolution/cron run prompts, by first-line opener, or a
 * body that ends on the appended current-time line (a config-overridden heartbeat prompt
 * matches no opener; the appended line is what identifies it). Empty means the row was
 * events only — internal all the same.
 */
export function isInternalRunPrompt(body: string): boolean {
  const trimmed = body.trim();
  if (!trimmed) {
    return true;
  }
  const lines = trimmed.split("\n");
  if (lines.length >= 2 && CURRENT_TIME_LINE_RE.test(lines[lines.length - 1] ?? "")) {
    return true;
  }
  const firstLine = (lines[0] ?? "").trimStart();
  return RUN_PROMPT_OPENERS.some((opener) => firstLine.startsWith(opener));
}

/**
 * The display read of a stored user turn: `""` when the row is an internal run (nothing
 * to show), otherwise the user's words with the event block taken off.
 *
 * `strip` is the caller's own stripper for what rides BEHIND the block — the sender
 * envelope, the per-turn context, the stamp. Each surface has one (the Control UI's
 * `stripUserTurn`, the gateway's `stripEnvelopeFromMessage`), and it must run on the
 * body: those strippers anchor the envelope at the start of the text, which the event
 * block is occupying. Text without an event block is returned as it came, `strip` never
 * called.
 */
export function stripSystemEventTurn(
  text: string,
  strip: (body: string) => string = (body) => body,
): string {
  const { eventsBlock, body } = splitDrainedSystemEvents(text);
  if (!eventsBlock) {
    return text;
  }
  const shown = strip(body);
  return isInternalRunPrompt(shown) ? "" : shown;
}

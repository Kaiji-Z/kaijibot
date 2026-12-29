import { collapseAttachmentMarkers } from "../../../src/shared/attachment-markers.js";
import { stripAbortedRunNote, stripPerTurnContext } from "../../../src/shared/per-turn-context.js";
import {
  splitDrainedSystemEvents,
  stripSystemEventTurn,
} from "../../../src/shared/system-event-turn.js";
import { asObject } from "../gateway/frames.ts";
import type { AgentEventPayload } from "../gateway/frames.ts";
import type { ChatMessageRow } from "../rpc/chat.ts";
import type { ReplyMeta } from "./reply-meta.ts";
import { botIdOfSessionKey } from "./run-steps.ts";
import type { FinalMessage, RunView, WorkBlock } from "./types.ts";

// The bot page's timeline model (spec 5.6 / 5.11): history messages and the live chat events
// become one list — user messages, assistant messages (final text wins over the streamed text),
// one activity block per run (the block's steps render in T2.6 — here it carries the folded
// run), and the 「新话题」 divider the reset flow inserts. Pure functions; tests replay fixtures.
// `buildTimeline` is the base list; the parts of each turn's work (spec §14.5) are attached on
// top of it by `domain/work-block.ts`, so this fold and its tests stay as they are.

export type TimelineEntry =
  | {
      kind: "message";
      role: "user" | "assistant";
      text: string;
      at: number;
      messageId: string | null;
      /** The gateway-injected failure shape (spec erratum R2). */
      failed: boolean;
      /** Shown the moment the user sent it; the gateway's own row is still on its way. */
      pending?: boolean;
      /** How long the turn took, on the reply of a turn that left no work to show (§14.5). */
      durationMs?: number;
      /** The reply's metadata line (ⓘ), when the display is on and the rows carry it. */
      meta?: ReplyMeta;
    }
  | {
      kind: "activity";
      runId: string;
      run: RunView;
      /** The final text of the run's assistant turn, when it has landed. */
      final: string | null;
      /** The turn's work in order (spec §14.5); absent until `buildWorkTimeline` attaches it. */
      block?: WorkBlock;
    };

export function textOfContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    const item = asObject(block);
    if (typeof item?.text === "string") {
      parts.push(item.text);
    }
  }
  return parts.join("");
}

const INJECTED_FAILURE_PREFIX = "⚠️ Agent failed before reply:";

export function isInjectedFailureRow(row: { provider?: string; content?: unknown }): boolean {
  if (row.provider !== "kaijibot") {
    return false;
  }
  return textOfContent(row.content).startsWith(INJECTED_FAILURE_PREFIX);
}

// Turns the gateway writes INTO the transcript for the model, not the user's words: the
// subagent-completion brief, a subagent's own briefing, the evolution signal, the follow-up
// prompt after an async command finished (or did not run). They render nowhere in the
// conversation (the run's block already says what happened); the old UI had no predicate for
// them either and they used to show as raw user bubbles.
const INTERNAL_CONTEXT_MARKERS = [
  "<<<BEGIN_KAIJIBOT_INTERNAL_CONTEXT>>>",
  "[Subagent Context]",
  "[Evolution Signal]",
  "An async command the user already approved has completed.",
  "An async command did not run.",
] as const;

export function isInternalContextText(text: string): boolean {
  const head = text.trimStart();
  return INTERNAL_CONTEXT_MARKERS.some((marker) => head.startsWith(marker));
}

/**
 * A labelled note the gateway appends as an assistant message — stored as `[label]\n\n<note>`
 * (chat-transcript-inject.ts) — is a record, not something the bot said. The `handoff` label is
 * the origin note left in the handing bot's own transcript (§8.5); the handoff strip shows that
 * record, so the note is not a reply. Seen live 2026-12-21: it rendered as the bot saying
 * 「[handoff] 已转交给「writer」：…」 under the reply it handed over. The receiver side's
 * `[Handoff]` marker line is a user turn and keeps its card.
 */
const GATEWAY_NOTE_LABEL_RE = /^\[handoff\](?:\s|$)/;

export function isGatewayNoteText(text: string): boolean {
  return GATEWAY_NOTE_LABEL_RE.test(text.trimStart());
}

/** A reply that is only the gateway's silence token (the old UI hides these, too). */
const SILENT_REPLY_RE = /^\s*NO_REPLY\s*$/;

/** Whether a stored user turn opens with the gateway's drained `System:` event block. */
function opensWithEvents(text: string): boolean {
  return splitDrainedSystemEvents(text).eventsBlock !== "";
}

/**
 * What the conversation shows of a stored user turn, read off its raw text: the user's words —
 * with queued events in front of them or without — or "" when the row is an internal run and
 * shows nothing.
 *
 * Only a row that OPENS with the event block is judged as a run; every other row is a
 * person's message whatever it says. The envelope stripper runs on what sits BEHIND the
 * block: it anchors at the start of a text, which the events occupy (review 2026-12-25: the
 * bubble showed the raw `Sender (untrusted metadata)` block, and the first cut also hid
 * messages that merely began like a run prompt).
 */
export function shownUserTurn(raw: string): string {
  return opensWithEvents(raw) ? stripSystemEventTurn(raw, stripUserTurn) : stripUserTurn(raw);
}

/** A turn that is not a message between the user and the bot: context the gateway wrote for the
 *  model (role user), the silence token or a labelled gateway note (role assistant). */
export function isSyntheticTurn(role: string, text: string): boolean {
  if (role === "user") {
    return isInternalContextText(text) || (opensWithEvents(text) && shownUserTurn(text) === "");
  }
  if (role === "assistant") {
    return SILENT_REPLY_RE.test(text) || isGatewayNoteText(text);
  }
  return true;
}

// ── A run's final text against its persisted mirror ──
//
// The `chat final` frame and the row the engine persisted for the same reply each reach the page
// on their own (the row first, the frame a moment later); a reply renders exactly once, whichever
// lands first. Since 2026-12-27 the row's `session.message` mirror names the run that wrote it
// (`runId`), and the two pair by that id; a row without one (an older gateway) pairs by words.
//
// The stream's text is ONE for the whole run, though: the gateway glues each model call's words
// to the last (src/gateway/server-chat.ts, `resolveMergedAssistantText`), so what the bot said
// before a tool call opens the reply that follows it, while the transcript keeps the reply as
// its own row (found 2026-12-26: the two never matched, and the reply stood twice).

const WHITESPACE_RUN = /\s+/g;
const WHITESPACE_CHAR = /\s/;

export function normalizeForCompare(text: string): string {
  return text.replace(WHITESPACE_RUN, " ").trim();
}

/** A run's final text, or null when the persisted mirror of it already renders as a message. */
export function finalForRun(
  run: RunView,
  finals: Record<string, { text: string }>,
  hasMirror: boolean,
): string | null {
  const final = finals[run.runId]?.text;
  if (!final || hasMirror) {
    return null;
  }
  return final;
}

/**
 * Where `head`'s words end inside the start of `text`, whitespace aside: null when `text`
 * opens with other words, or stops before `head` is said.
 */
function afterHeadWords(text: string, head: string): number | null {
  let atText = 0;
  let atHead = 0;
  while (atHead < head.length) {
    const want = head[atHead];
    if (want === undefined || WHITESPACE_CHAR.test(want)) {
      atHead += 1;
      continue;
    }
    const have = text[atText];
    if (have === undefined) {
      return null;
    }
    if (WHITESPACE_CHAR.test(have)) {
      atText += 1;
      continue;
    }
    if (have !== want) {
      return null;
    }
    atText += 1;
    atHead += 1;
  }
  return atText;
}

/**
 * A run's streamed text once the words the block already shows come off its head. The remarks
 * — what the bot said before a tool call — are taken off in order, each where the stream opens
 * with it; the first that does not match ends it, and a stream that has not reached a remark's
 * end is left whole. Whitespace is laid out differently in the stream and in the rows (the
 * stream is trimmed and cleaned); the words are what match.
 */
export function afterRemarks(text: string, remarks: readonly string[]): string {
  let rest = text;
  for (const remark of remarks) {
    const cut = afterHeadWords(rest, remark);
    if (cut === null) {
      break;
    }
    rest = cut > 0 ? rest.slice(cut).replace(/^\s+/, "") : rest;
  }
  return rest;
}

/**
 * The persisted row of a final message: the same words, whitespace aside — or the final with
 * the words said before the reply off its head. `saidBefore` is what the run said on the way
 * (its calls that ended on a tool) and its older saves; without it a row the final merely ends
 * with is another message, not the reply.
 */
export function isFinalMirror(
  rowText: string,
  finalText: string,
  saidBefore: readonly string[] = [],
): boolean {
  const row = normalizeForCompare(rowText);
  const final = normalizeForCompare(finalText);
  if (row === final) {
    return true;
  }
  return saidBefore.length > 0 && normalizeForCompare(afterRemarks(finalText, saidBefore)) === row;
}

/**
 * An earlier persisted snapshot of the final message: a strict prefix of it. The gateway saves
 * a streaming assistant message several times, each save its own row.
 */
export function isFinalSnapshot(rowText: string, finalText: string): boolean {
  const text = normalizeForCompare(rowText);
  const final = normalizeForCompare(finalText);
  return text.length > 0 && final.length > text.length && final.startsWith(text);
}

// The gateway wraps an inbound message for the agent transcript ("Sender (untrusted metadata)"
// JSON block + a timestamp line). History rows come back stripped, but the live `session.message`
// mirror carries the envelope (live capture 2026-12-20) — the display strips it so both paths
// look the same. The stored row stays untouched; only what renders (and what 重试 re-sends) is
// cleaned.
const ENVELOPE_RE = /^Sender \(untrusted metadata\):\n```json[\s\S]*?\n```(?:\s*\[[^\]]*\] ?)?/;
// Some mirrors carry only the timestamp line (no metadata block) — live capture 2026-12-20.
const TIMESTAMP_RE = /^\s*\[[^\]]*\d{4}-\d{2}-\d{2}[^\]]*\] ?/;
// The gateway re-persists the sent message with this envelope after the run (11 s later in the
// live capture); the envelope's presence is what marks a mirror, not the timing.
const ENVELOPE_MARK_RE = /Sender \(untrusted metadata\)/;

export function stripGatewayEnvelope(text: string): string {
  const stripped = text.replace(ENVELOPE_RE, "").replace(TIMESTAMP_RE, "");
  // Only envelope-carrying texts get trimmed (clean text passes through byte-for-byte).
  return stripped === text ? text : stripped.replace(/^\s+/, "");
}

// The directive tags the system prompt has the model open a reply with. The delivered final and
// `chat.history` come without them; the live `session.message` mirror carries the stored turn raw
// (seen on a phone 2026-12-27: one answer twice, its second copy opening with the tag).
const DIRECTIVE_TAG_RE =
  /\[\[\s*(?:audio_as_voice|reply_to_current|reply_to\s*:\s*[^\]\n]+)\s*\]\]/gi;

/** A reply as the conversation shows it: the gateway's envelope and its directive tags are off. */
export function stripAssistantTurn(text: string): string {
  return stripGatewayEnvelope(text).replace(DIRECTIVE_TAG_RE, "");
}

/**
 * What the user typed, read off the gateway's stored row of their turn. Between the envelope
 * and the stamped words rides the per-turn context — the cognitive layer's mode section on
 * every turn since the prompt-cache split, with the corrections picked for the message
 * (seen on a phone as the user's own message, 2026-12-24). It is the model's, not the user's:
 * it comes off with the envelope, so the row reads as the words the user sent and a retry
 * re-sends them.
 *
 * Ahead of even the envelope stands the reply path's note after a stopped run (a steer aborts
 * the run in flight the same way). The envelope stripper anchors at the start of the text, so
 * the note comes off first: it used to keep the whole row on screen as a second bubble
 * (a phone, 2026-12-27).
 *
 * At the end of the words an image attached for a model without vision is named without the
 * gateway's path to the file — the live mirror carries the stored turn raw, the history rows
 * come back already collapsed (the gateway's `stripEnvelopeFromMessage`).
 */
export function stripUserTurn(text: string): string {
  const withoutContext = stripPerTurnContext(stripAbortedRunNote(text).replace(ENVELOPE_RE, ""));
  const stripped = collapseAttachmentMarkers(withoutContext).replace(TIMESTAMP_RE, "");
  // Only envelope-carrying texts get trimmed (clean text passes through byte-for-byte).
  return stripped === text ? text : stripped.replace(/^\s+/, "");
}

/** A row's words by role: a user's turn carries the per-turn context, a reply the directive tags. */
export function stripRowText(row: ChatMessageRow): string {
  const text = textOfContent(row.content);
  return row.role === "user" ? stripUserTurn(text) : stripAssistantTurn(text);
}

/**
 * A message preview of a row whose role the page does not know. The transcript envelope marks
 * a user's stored turn; anything else is read as a reply, its own headings included — a reply
 * may quote a "## Current Mode" paragraph and is the bot's words all the same.
 */
export function stripPreview(text: string): string {
  return ENVELOPE_MARK_RE.test(text) ? stripUserTurn(text) : stripAssistantTurn(text);
}

export { ENVELOPE_MARK_RE };

function messageKey(row: { messageId?: string; timestamp?: number; role?: string }): string {
  if (row.messageId) {
    return `id:${row.messageId}`;
  }
  return `t:${row.role ?? ""}:${row.timestamp ?? 0}`;
}

/** Merges one `session.message` row into a message list by messageId (dedupe, replace-in-place). */
export function mergeMessageRow(rows: ChatMessageRow[], row: ChatMessageRow): ChatMessageRow[] {
  const key = messageKey(row);
  const index = rows.findIndex((existing) => messageKey(existing) === key);
  if (index >= 0) {
    const next = [...rows];
    next[index] = row;
    return next;
  }
  return [...rows, row];
}

/**
 * The gateway persists a streaming assistant message several times (each save is its own row
 * with a fresh id — live capture 2026-12-20), and turns also leave EMPTY assistant placeholder
 * rows. The old UI hides the silent ones (`isAssistantSilentReply`) and renders the streamed
 * text once; here: drop empty assistant rows, then collapse any assistant row whose text is a
 * prefix of a later assistant row's text (same turn, earlier snapshot). Two identical failure
 * notices from two separate runs also collapse — the newer one stands for both. The search for
 * a later save ends at the user's next words: a reply under them is another turn's, however it
 * opens (two turns whose replies opened alike used to lose the first answer, 2026-12-27).
 */
export function collapseAssistantRows(rows: ChatMessageRow[]): ChatMessageRow[] {
  const byTime = rows.toSorted((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
  const texts = byTime.map((row) =>
    row.role === "assistant" ? stripAssistantTurn(textOfContent(row.content)) : null,
  );
  const drop = new Set<number>();
  for (let i = 0; i < byTime.length; i += 1) {
    if (texts[i] === null) {
      continue;
    }
    const text = texts[i]!;
    if (!text.trim()) {
      drop.add(i);
      continue;
    }
    for (let j = i + 1; j < byTime.length; j += 1) {
      if (byTime[j]?.role === "user") {
        break;
      }
      if (texts[j] === null) {
        continue;
      }
      const later = texts[j]!;
      if (later.startsWith(text)) {
        drop.add(i);
        break;
      }
    }
  }
  return byTime.filter((_, index) => !drop.has(index));
}

export type BuildTimelineInput = {
  rows: ChatMessageRow[];
  runs: RunView[];
  /** Keyed by runId: a run's block carries its own final and nothing else. */
  finals: Record<string, FinalMessage>;
};

/** What the timeline shows while a run streams. */
export interface StreamingView {
  /** The entries that render; the run's own persisted saves of the streamed message are out. */
  entries: TimelineEntry[];
  /** The live bubble's text: the stream — or the run's newest persisted row when that save is
   *  ahead of the throttled stream. The longest text wins, so a reply never shows twice. */
  streamText: string;
}

/**
 * While a run streams, the gateway's intermediate saves of the streaming message arrive as
 * rows too. The live bubble stands for every one of them (a row that reads as the start of the
 * streamed text), so they are hidden here, where the streamed text is at hand — the store
 * never holds it (it buffers in the Timeline).
 *
 * The stream is throttled on its way to the client, so a save can land AHEAD of it (seen live
 * 2026-12-21: a longer row beside a shorter live bubble for about a second). The run's newest
 * row is then the better copy of the same message: the row steps aside and its text is what
 * the bubble shows. A row that reads as another message (the reply written before a tool
 * call) is not a save of the stream and stays.
 */
export function viewWhileStreaming(
  entries: TimelineEntry[],
  streamingRunId: string | null,
  streamingText: string,
): StreamingView {
  const stream = streamingRunId ? normalizeForCompare(streamingText) : "";
  if (!streamingRunId || !stream) {
    return { entries, streamText: streamingText };
  }
  const blockIndex = entries.findIndex(
    (entry) => entry.kind === "activity" && entry.runId === streamingRunId,
  );
  if (blockIndex < 0) {
    return { entries, streamText: streamingText };
  }
  // The run's rows run from its block to the next block or the user's next message.
  const rows: Extract<TimelineEntry, { kind: "message" }>[] = [];
  for (let index = blockIndex + 1; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.kind === "activity" || entry.role === "user") {
      break;
    }
    rows.push(entry);
  }
  let liveText = streamingText;
  const shown = rows.filter((entry, index) => {
    const text = normalizeForCompare(entry.text);
    if (!text) {
      return true;
    }
    const newest = index === rows.length - 1;
    if (newest && text.length > stream.length && text.startsWith(stream)) {
      liveText = entry.text;
      return false;
    }
    return !stream.startsWith(text);
  });
  if (shown.length === rows.length) {
    return { entries, streamText: liveText };
  }
  return {
    entries: [
      ...entries.slice(0, blockIndex + 1),
      ...shown,
      ...entries.slice(blockIndex + 1 + rows.length),
    ],
    streamText: liveText,
  };
}

/** `viewWhileStreaming`'s entries alone. */
export function hideStreamSnapshots(
  entries: TimelineEntry[],
  streamingRunId: string | null,
  streamingText: string,
): TimelineEntry[] {
  return viewWhileStreaming(entries, streamingRunId, streamingText).entries;
}

type ActivityEntry = Extract<TimelineEntry, { kind: "activity" }>;

/** How far back a re-persisted user mirror may sit from the user's own row. */
const USER_MIRROR_LOOKBACK = 12;

/**
 * Whether the user row being placed is the copy the gateway re-persists of a row already on
 * screen: the nearest earlier user entry with the same words, when that entry is the gateway's
 * own echo of the words just sent — a row without the envelope (`echoedRows`). A stored turn is
 * never the original: after a reload every row is stored, and two turns with the same words are
 * two (the second used to be swallowed, 2026-12-27).
 */
function isRepeatedUserMirror(
  entries: TimelineEntry[],
  text: string,
  echoedRows: ReadonlySet<TimelineEntry>,
): boolean {
  const floor = Math.max(0, entries.length - USER_MIRROR_LOOKBACK);
  for (let index = entries.length - 1; index >= floor; index -= 1) {
    const entry = entries[index];
    if (entry?.kind === "message" && entry.role === "user" && entry.text === text) {
      return echoedRows.has(entry);
    }
  }
  return false;
}

/** The row with its first text block replaced by `text`; the other blocks (media) stay. */
function withFirstText(row: ChatMessageRow, text: string): ChatMessageRow {
  if (Array.isArray(row.content)) {
    let replaced = false;
    const content = row.content.map((block) => {
      const item = asObject(block);
      if (!replaced && item?.type === "text" && typeof item.text === "string") {
        replaced = true;
        return { ...item, text };
      }
      return block;
    });
    return { ...row, content };
  }
  return { ...row, content: text };
}

/**
 * A stored user turn as the conversation shows it: the row itself when it is a person's
 * message, `null` when it is a turn the gateway wrote for the model, and the row with only
 * the user's words left in it when queued events rode in front of them (see `shownUserTurn`).
 * The bare-marker rules (`[Subagent Context]`, the old `[Evolution Signal]` prefix shape)
 * stay ahead of it. chat.history reloads arrive with these rows BLANKED — the gateway keeps
 * the row's place with its words gone, because the place is where one run ends and the next
 * begins (work-block turns) — and the live `session.message` mirror arrives verbatim, so the
 * timeline judges the row itself either way.
 */
export function conversationUserRow(row: ChatMessageRow): ChatMessageRow | null {
  if (row.role !== "user") {
    return row;
  }
  const raw = textOfContent(row.content);
  const shown = shownUserTurn(raw);
  // An empty shown text is the gateway's blanked marker (or an empty row): nothing to show.
  if (!shown || isInternalContextText(shown)) {
    return null;
  }
  if (!opensWithEvents(raw)) {
    return row;
  }
  return withFirstText(row, shown);
}

/** The rows that are conversation (see `isSyntheticTurn`): what both timelines are built of. */
function conversationRows(rows: ChatMessageRow[]): ChatMessageRow[] {
  return rows
    .map(conversationUserRow)
    .filter((row): row is ChatMessageRow => row !== null)
    .filter((row) => !isSyntheticTurn(row.role ?? "", stripRowText(row)));
}

export function buildTimeline(input: BuildTimelineInput): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const runsByEndOrder = input.runs.toSorted((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const runIterator = runsByEndOrder[Symbol.iterator]();
  let nextRun = runIterator.next();

  // Turns that are not conversation are out before anything else: they render nowhere, and
  // they take no part in the snapshot collapse below (which drops a row when a later one
  // starts with it).
  const rowsByTime = collapseAssistantRows(conversationRows(input.rows));
  // The latest run whose final is known, with the block that carries it. Its rows — snapshots
  // of the final, then the mirror — are judged against that text whether or not the mirror is
  // already on screen. `said` is what the run said before its reply so far; `mirror` is the
  // reply's own row when it is on screen (found ahead, see `mirrorRowOf`). (A holder, not a
  // `let`: blocks are pushed from a closure.)
  const open: {
    final: {
      block: ActivityEntry;
      text: string;
      said: string[];
      mirror: ChatMessageRow | undefined;
    } | null;
  } = { final: null };
  // The user entries on screen that came from a row without the envelope — the gateway's own
  // echo of the words just sent. Only their stored copy is a mirror (see `isRepeatedUserMirror`).
  const echoedRows = new Set<TimelineEntry>();

  // The reply's own row inside a run's window, read in time order. By id first: the run's last
  // assistant row that no tool call followed — the `session.message` mirror names the run that
  // wrote it (gateway, 2026-12-27), and it is the reply whatever its words (a call a tool
  // followed is a remark; a run whose last words are a remark pairs by words below). Before the
  // id the two were matched by words alone, and a final whose words came through differently
  // from its row stood beside it (a phone: `**` as `*`, a code fence as one backtick). Without
  // an id the words decide, as before: the same words as the final, or the final with what came
  // before it off its head. What comes before is the run's own — the words of a call a tool
  // followed, an older save of the reply — and each row met on the way is taken as said before
  // the next is judged.
  const mirrorRowOf = (
    final: string,
    runId: string,
    windowStart: number,
    windowEnd: number,
  ): ChatMessageRow | undefined => {
    let byId: ChatMessageRow | undefined;
    for (const row of rowsByTime) {
      const at = row.timestamp ?? 0;
      if (row.role !== "assistant" || at < windowStart || at >= windowEnd) {
        continue;
      }
      if (row.runId === runId && row.stopReason !== "toolUse") {
        byId = row;
      }
    }
    if (byId) {
      return byId;
    }
    const saidBefore: string[] = [];
    for (const row of rowsByTime) {
      const at = row.timestamp ?? 0;
      if (row.role !== "assistant" || at < windowStart || at >= windowEnd) {
        continue;
      }
      // The mirror's words as the conversation shows them: a stored turn keeps the reply tag
      // the delivered final lost, and the two are the same reply.
      const text = stripRowText(row);
      if (isFinalMirror(text, final, saidBefore)) {
        return row;
      }
      if (text && (isFinalSnapshot(text, final) || row.stopReason === "toolUse")) {
        saidBefore.push(text);
      }
    }
    return undefined;
  };

  const blockFor = (run: RunView, hasMirror: boolean): ActivityEntry => ({
    kind: "activity",
    runId: run.runId,
    run,
    final: finalForRun(run, input.finals, hasMirror),
  });
  const nextRunAt = (): number =>
    nextRun.done ? Number.POSITIVE_INFINITY : (nextRun.value?.startedAt ?? 0);
  const pushBlock = (run: RunView, windowEnd: number) => {
    const final = input.finals[run.runId]?.text;
    const mirror = final ? mirrorRowOf(final, run.runId, run.startedAt ?? 0, windowEnd) : undefined;
    const block = blockFor(run, mirror !== undefined);
    entries.push(block);
    open.final = final ? { block, text: final, said: [], mirror } : null;
  };

  for (const row of rowsByTime) {
    // Only a user's words and a bot's reply are messages (the rows of a tool's result and the
    // turns the gateway wrote are already out — see `rowsByTime`). A tool's result row (the raw
    // JSON of what a tool returned) is not something the bot said — it used to render as bot
    // speech whenever a session with tool calls was reopened.
    if (row.role !== "user" && row.role !== "assistant") {
      continue;
    }
    const role = row.role;
    const at = row.timestamp ?? 0;
    const rawText = textOfContent(row.content);
    const text = stripRowText(row);

    // Assistant rows that belong to a run come after the run's activity block; user rows and
    // orphan rows just take their place in time order.
    if (role === "assistant" && !nextRun.done) {
      const run = nextRun.value;
      if ((run.startedAt ?? 0) <= at) {
        // The mirror window ends where the following run begins: advance before measuring it.
        nextRun = runIterator.next();
        pushBlock(run, nextRunAt());
      }
    }
    // The gateway re-persists the sent message with the transcript envelope seconds after the
    // run (live capture 2026-12-20) — the mirror is dropped when the gateway's own echo of the
    // words is the nearest earlier user entry that reads identically. The run's block and reply
    // sit between the two, so the look-back is not limited to the previous entry.
    const userMirror =
      role === "user" &&
      ENVELOPE_MARK_RE.test(rawText) &&
      isRepeatedUserMirror(entries, text, echoedRows);
    // The user's next turn closes the run's window (their re-persisted mirror is not a turn).
    if (role === "user" && !userMirror) {
      open.final = null;
    }
    if (userMirror) {
      continue;
    }
    if (role === "assistant") {
      const current = open.final;
      if (current) {
        // The reply's own row, found ahead when the block was pushed — by id or by words.
        if (row === current.mirror || isFinalMirror(text, current.text, current.said)) {
          // The persisted mirror: the row stands for the text from here on.
          current.block.final = null;
          open.final = null;
        } else {
          // Said before the reply: a call a tool followed, an older save of the reply.
          if (text && (isFinalSnapshot(text, current.text) || row.stopReason === "toolUse")) {
            current.said.push(text);
          }
          // An older save of the reply steps aside for the final on the block — unless the
          // reply's own row is on screen. The block then shows nothing, and a call a tool
          // followed is a message of its own: its words are the head of the stream, which is
          // what made it read as a save (2026-12-27: the remark was gone until a reload).
          const remarkBesideItsReply = current.mirror !== undefined && row.stopReason === "toolUse";
          if (!remarkBesideItsReply && isFinalSnapshot(text, current.text)) {
            continue;
          }
        }
      }
    }
    const entry: TimelineEntry = {
      kind: "message",
      role,
      text,
      at,
      messageId: row.messageId ?? null,
      failed: role === "assistant" && isInjectedFailureRow(row),
    };
    if (role === "user" && !ENVELOPE_MARK_RE.test(rawText)) {
      echoedRows.add(entry);
    }
    entries.push(entry);
  }
  while (!nextRun.done) {
    const run = nextRun.value;
    nextRun = runIterator.next();
    pushBlock(run, nextRunAt());
  }
  return entries;
}

// ── The room timeline (spec §5.7 / §7.5): one merged view over every member's room session ──

/**
 * The fixed header the gateway puts on a room message (§8.5, mirrors formatRoomBrief): the
 * 【房间：/[Room: line, the 其他成员 routing line, then a blank — the routing lines differ per
 * recipient, so stripping both is what lets the §7.5 dedup recognize one broadcast.
 */
const ROOM_BRIEF_HEADER_PREFIXES = [
  "【房间：",
  "[Room:",
  "其他成员在这个房间里的对话：",
  "这个房间里没有其他成员的对话。",
  "Other members' conversations in this room:",
  "There are no other members' conversations in this room.",
] as const;

export function isRoomBriefText(text: string): boolean {
  const firstLine = text.split("\n", 1)[0] ?? "";
  const trimmed = firstLine.trimStart();
  return (
    trimmed.startsWith(ROOM_BRIEF_HEADER_PREFIXES[0]!) ||
    trimmed.startsWith(ROOM_BRIEF_HEADER_PREFIXES[1]!)
  );
}

/** The user's own words: everything after the brief's header lines (and the blank that follows). */
export function stripRoomBrief(text: string): string {
  if (!isRoomBriefText(text)) {
    return text;
  }
  const lines = text.split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = (lines[index] ?? "").trimStart();
    if (ROOM_BRIEF_HEADER_PREFIXES.some((prefix) => line.startsWith(prefix))) {
      index += 1;
      continue;
    }
    if (line === "") {
      index += 1;
      continue;
    }
    break;
  }
  return lines.slice(index).join("\n").trim();
}

/** One member's room-session history, ready to merge (spec §7.5: one chat.history per member). */
export interface RoomSource {
  botId: string;
  sessionKey: string;
  rows: ChatMessageRow[];
}

/** A merged room message; `botId` names the member whose session carries it. */
export interface RoomMessageEntry {
  kind: "message";
  role: "user" | "assistant";
  text: string;
  at: number;
  messageId: string | null;
  failed: boolean;
  botId: string | null;
  /** The member session the message came from (matches a run's own session). */
  sessionKey: string;
  /** §7.5: one user broadcast shown once, annotated with every bot it went to. */
  sentTo: string[];
}

/** bot → bot relay (sessions_send), recognized from the sender's agent events (§7.5). */
export interface RoomRelayEntry {
  kind: "relay";
  fromBotId: string;
  toBotId: string;
  at: number;
}

export type RoomTimelineEntry =
  | RoomMessageEntry
  | RoomRelayEntry
  | { kind: "activity"; runId: string; run: RunView; final: string | null };

/**
 * §7.5's dedup: the user's one message lands in EVERY receiving bot's session — role user,
 * identical text after the brief strip, within 2 s, from different sessions → shown once with
 * `sentTo` naming each bot. Assistant messages never dedupe.
 */
export function dedupeRoomBroadcasts(entries: RoomMessageEntry[]): RoomMessageEntry[] {
  const kept: RoomMessageEntry[] = [];
  for (const entry of entries) {
    if (entry.role === "user") {
      // The copies of one broadcast can be separated by a bot's reply (independent session
      // transcripts stamp independently), so scan back through the 2s window instead of
      // comparing with the previous entry only.
      let merged = false;
      for (let index = kept.length - 1; index >= 0; index -= 1) {
        const previous = kept[index]!;
        if (entry.at - previous.at > 2000) {
          break;
        }
        if (
          previous.role === "user" &&
          previous.text === entry.text &&
          previous.botId !== entry.botId
        ) {
          if (!previous.sentTo.includes(entry.botId ?? "")) {
            previous.sentTo = [...previous.sentTo, entry.botId ?? ""].filter((id) => id);
          }
          merged = true;
          break;
        }
      }
      if (merged) {
        continue;
      }
    }
    kept.push({ ...entry, sentTo: entry.role === "user" ? [entry.botId ?? ""] : [] });
  }
  return kept;
}

/** All member histories → one message list, oldest first, broadcasts deduped (§7.5). */
export function mergeRoomHistories(sources: RoomSource[]): RoomMessageEntry[] {
  const entries: RoomMessageEntry[] = [];
  for (const source of sources) {
    for (const row of collapseAssistantRows(conversationRows(source.rows))) {
      // Only a user's words and a bot's reply are messages (the rows of a tool's result and the
      // gateway-written turns — a subagent brief, the follow-up after an async command, the
      // silence token, a handoff's origin note — are already out; they used to render in the
      // room as speech).
      if (row.role !== "user" && row.role !== "assistant") {
        continue;
      }
      const role = row.role;
      const rawText = textOfContent(row.content);
      // The brief line is the gateway's routing note, not the user's words (§8.5).
      const text =
        role === "user" ? stripUserTurn(stripRoomBrief(rawText)) : stripAssistantTurn(rawText);
      entries.push({
        kind: "message",
        role,
        text,
        at: row.timestamp ?? 0,
        messageId: row.messageId ?? null,
        failed: role === "assistant" && isInjectedFailureRow(row),
        botId: source.botId,
        sessionKey: source.sessionKey,
        sentTo: [],
      });
    }
  }
  const byTime = entries.toSorted((a, b) => a.at - b.at);
  return dedupeRoomBroadcasts(byTime);
}

/**
 * The tool-start recognition (§7.5): a bot relaying into another bot's session through its
 * `sessions_send` tool becomes one 「A → B」 row. Non-relay events return null.
 */
export function relayFromAgentEvent(payload: AgentEventPayload): RoomRelayEntry | null {
  if (payload.stream !== "tool") {
    return null;
  }
  const data = payload.data ?? {};
  if (data.phase !== "start" || data.name !== "sessions_send") {
    return null;
  }
  const args = asObject(data.args) ?? {};
  // The real tool takes sessionKey | label | agentId (sessions-send-tool.ts) — there is no
  // `target` arg. A bare label cannot be mapped to a bot without the session registry, so a
  // label-relay produces no A→B row (known limit).
  const sessionKeyArg = typeof args.sessionKey === "string" ? args.sessionKey : "";
  const toBotId =
    botIdOfSessionKey(sessionKeyArg) ??
    (typeof args.agentId === "string" && args.agentId ? args.agentId : null);
  const fromBotId = botIdOfSessionKey(payload.sessionKey ?? "");
  if (!toBotId || !fromBotId) {
    return null;
  }
  return { kind: "relay", fromBotId, toBotId, at: payload.ts ?? 0 };
}

/**
 * The merged room view (§5.7): messages, one activity block per run of the room sessions and
 * the relay rows, all in time order (a run or relay at the same time renders before the
 * message it precedes).
 *
 * A run's final is then read against the run's own rows (`finalAgainstRows`): the block says
 * what they do not.
 */
export function roomTimelineOf(input: {
  messages: RoomMessageEntry[];
  runs: RunView[];
  /** Keyed by runId (a run's block carries its own final, never another run's). */
  finals: Record<string, { text: string }>;
  relays: RoomRelayEntry[];
}): RoomTimelineEntry[] {
  type Timed = { at: number; priority: number; entry: RoomTimelineEntry };
  const timed: Timed[] = [];
  for (const message of input.messages) {
    timed.push({ at: message.at, priority: 2, entry: message });
  }
  for (const run of input.runs) {
    timed.push({
      at: run.startedAt ?? 0,
      priority: 0,
      entry: { kind: "activity", runId: run.runId, run, final: null },
    });
  }
  for (const relay of input.relays) {
    timed.push({ at: relay.at, priority: 1, entry: relay });
  }
  const entries = timed
    .toSorted((a, b) => a.at - b.at || a.priority - b.priority)
    .map((item) => item.entry);
  const hidden = new Set<RoomMessageEntry>();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.kind !== "activity") {
      continue;
    }
    entry.final = finalAgainstRows(
      input.finals[entry.runId]?.text,
      replyRowsAfter(entries, index),
      hidden,
    );
  }
  return hidden.size === 0
    ? entries
    : entries.filter((item) => !(item.kind === "message" && hidden.has(item)));
}

/** A run's reply rows: the assistant messages of its own session from its block to that
 *  member's next block. The room interleaves several sessions — another member's rows, blocks
 *  and relays in between are not this run's. */
function replyRowsAfter(entries: RoomTimelineEntry[], blockIndex: number): RoomMessageEntry[] {
  const block = entries[blockIndex];
  if (!block || block.kind !== "activity") {
    return [];
  }
  const sessionKey = block.run.sessionKey;
  const rows: RoomMessageEntry[] = [];
  for (let index = blockIndex + 1; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.kind === "activity" && entry.run.sessionKey === sessionKey) {
      break;
    }
    if (entry.kind === "message" && entry.role === "assistant" && entry.sessionKey === sessionKey) {
      rows.push(entry);
    }
  }
  return rows;
}

/**
 * What a run's block says of its final, beside the run's rows — each word once (2026-12-27; the
 * room used to show the whole final on the block whatever its rows said).
 *
 * The final's text is ONE for the whole run: it opens with what the bot said before a tool
 * call, while the transcript keeps each of those as its own row. So the rows are read in order
 * against the final: each one the rest of the final opens with was said before the reply, and
 * stays the member's own row. The last of them is the reply's own row (the same words: the rows
 * render it and the block says nothing) or a save of it on its way (a start of those words: the
 * block's final stands for it). A row the final does not open with is another message and is
 * left alone. What the block says is the final without the words its rows already say.
 */
function finalAgainstRows(
  final: string | undefined,
  rows: RoomMessageEntry[],
  hidden: Set<RoomMessageEntry>,
): string | null {
  if (!final) {
    return null;
  }
  let rest = normalizeForCompare(final);
  const said: string[] = [];
  let mirrored = false;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const text = normalizeForCompare(row.text);
    if (!text || !rest.startsWith(text)) {
      continue;
    }
    if (index === rows.length - 1) {
      if (text === rest) {
        mirrored = true;
      } else {
        hidden.add(row);
      }
      break;
    }
    said.push(row.text);
    rest = rest.slice(text.length).trimStart();
  }
  if (mirrored) {
    return null;
  }
  const own = afterRemarks(final, said);
  return own.trim() ? own : null;
}

/** A member's reply on its way: the run's streamed text, and the session it streams in. */
export interface RoomStream {
  sessionKey: string;
  text: string;
}

/** What the room shows while its members' replies stream. */
export interface RoomStreamingView {
  /** The entries that render; each streaming run's own rows step aside for its live bubble. */
  entries: RoomTimelineEntry[];
  /** Keyed by runId: the live bubble's text of a streaming run whose block is on the page. */
  live: Record<string, string>;
  /** The streaming runs whose block is not on the page yet, in the order they came: their
   *  bubbles stand at the end of the timeline. */
  waiting: string[];
}

/**
 * While a member's run streams, the gateway's intermediate saves of the streamed message land
 * as that session's rows too, and so does what was said before a tool call (the stream opens
 * with it). The live bubble says all the run's words so far and stands for every one of them;
 * when the final lands the stream ends, the rows come back, and `roomTimelineOf` sorts out
 * which of them render (`finalAgainstRows`).
 *
 * The stream is throttled on its way to the client, so a save can land AHEAD of it (seen live
 * on the bot page 2026-12-21). The run's newest row is then the better copy of the same
 * message: the bubble shows the rows' words — what was said before, then that row.
 */
export function viewRoomWhileStreaming(
  entries: RoomTimelineEntry[],
  streams: Record<string, RoomStream>,
): RoomStreamingView {
  const runIds = Object.keys(streams).filter((runId) => normalizeForCompare(streams[runId]!.text));
  if (runIds.length === 0) {
    return { entries, live: {}, waiting: [] };
  }
  const hidden = new Set<RoomMessageEntry>();
  const live: Record<string, string> = {};
  const waiting: string[] = [];
  for (const runId of runIds) {
    const stream = streams[runId]!;
    const blockIndex = entries.findIndex(
      (entry) => entry.kind === "activity" && entry.runId === runId,
    );
    if (blockIndex < 0) {
      waiting.push(runId);
      continue;
    }
    const rows = replyRowsAfter(entries, blockIndex);
    let rest = normalizeForCompare(stream.text);
    let liveText = stream.text;
    const said: string[] = [];
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]!;
      const text = normalizeForCompare(row.text);
      const newest = index === rows.length - 1;
      if (!text) {
        continue;
      }
      if (!rest.startsWith(text)) {
        // The newest row, ahead of the stream: a longer start of the same message.
        if (newest && text.startsWith(rest)) {
          hidden.add(row);
          liveText = [...said, row.text].join("\n\n");
        }
        continue;
      }
      hidden.add(row);
      if (!newest) {
        said.push(row.text);
        rest = rest.slice(text.length).trimStart();
      }
    }
    live[runId] = liveText;
  }
  return {
    entries:
      hidden.size === 0
        ? entries
        : entries.filter((entry) => !(entry.kind === "message" && hidden.has(entry))),
    live,
    waiting,
  };
}

import { asObject } from "../gateway/frames.ts";
import type { AgentEventPayload } from "../gateway/frames.ts";
import type { ChatMessageRow } from "../rpc/chat.ts";
import { botIdOfSessionKey } from "./run-steps.ts";
import type { FinalMessage, RunView } from "./types.ts";

// The bot page's timeline model (spec 5.6 / 5.11): history messages and the live chat events
// become one list — user messages, assistant messages (final text wins over the streamed text),
// one activity block per run (the block's steps render in T2.6 — here it carries the folded
// run), and the 「新话题」 divider the reset flow inserts. Pure functions; tests replay fixtures.

export type TimelineEntry =
  | {
      kind: "message";
      role: "user" | "assistant";
      text: string;
      at: number;
      messageId: string | null;
      /** The gateway-injected failure shape (spec erratum R2). */
      failed: boolean;
    }
  | {
      kind: "activity";
      runId: string;
      run: RunView;
      /** The final text of the run's assistant turn, when it has landed. */
      final: string | null;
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
// subagent-completion brief, a subagent's own briefing, the evolution signal. They render
// nowhere in the conversation (the run's block already says a subtask ran); the old UI had no
// predicate for them either and they used to show as raw user bubbles.
const INTERNAL_CONTEXT_MARKERS = [
  "<<<BEGIN_KAIJIBOT_INTERNAL_CONTEXT>>>",
  "[Subagent Context]",
  "[Evolution Signal]",
] as const;

export function isInternalContextText(text: string): boolean {
  const head = text.trimStart();
  return INTERNAL_CONTEXT_MARKERS.some((marker) => head.startsWith(marker));
}

/** An assistant turn that is only the gateway's silence token (the old UI hides these, too). */
const SILENT_REPLY_RE = /^\s*NO_REPLY\s*$/;

// ── A run's final text against its persisted mirror ──
//
// The `chat final` frame lands first; the gateway persists the same assistant message as its
// own row seconds later. Both carry the same text, so the block shows the final only until that
// row is on screen — a reply renders exactly once, whichever lands first.

const WHITESPACE_RUN = /\s+/g;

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

/** The persisted row of a final message (same text, whitespace aside). */
export function isFinalMirror(rowText: string, finalText: string): boolean {
  return normalizeForCompare(rowText) === normalizeForCompare(finalText);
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
 * notices from two separate runs also collapse — the newer one stands for both.
 */
export function collapseAssistantRows(rows: ChatMessageRow[]): ChatMessageRow[] {
  const byTime = rows.toSorted((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
  const texts = byTime.map((row) => (row.role === "assistant" ? textOfContent(row.content) : null));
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

/**
 * While a run streams, the gateway's intermediate saves of the streaming message arrive as
 * rows too. The live bubble stands for every one of them (a row that reads as the start of the
 * streamed text), so they are hidden here, where the streamed text is at hand — the store
 * never holds it (it buffers in the Timeline).
 */
export function hideStreamSnapshots(
  entries: TimelineEntry[],
  streamingRunId: string | null,
  streamingText: string,
): TimelineEntry[] {
  const stream = streamingRunId ? normalizeForCompare(streamingText) : "";
  if (!streamingRunId || !stream) {
    return entries;
  }
  const blockIndex = entries.findIndex(
    (entry) => entry.kind === "activity" && entry.runId === streamingRunId,
  );
  if (blockIndex < 0) {
    return entries;
  }
  const block = entries[blockIndex];
  if (block?.kind !== "activity") {
    return entries;
  }
  const kept: TimelineEntry[] = entries.slice(0, blockIndex + 1);
  for (let index = blockIndex + 1; index < entries.length; index += 1) {
    const entry = entries[index]!;
    // The run's rows run from its block to the next block or the user's next message.
    if (entry.kind === "activity" || entry.role === "user") {
      return kept.length === index ? entries : [...kept, ...entries.slice(index)];
    }
    const text = normalizeForCompare(entry.text);
    if (text && stream.startsWith(text)) {
      continue;
    }
    kept.push(entry);
  }
  return kept.length === entries.length ? entries : kept;
}

type ActivityEntry = Extract<TimelineEntry, { kind: "activity" }>;

/** How far back a re-persisted user mirror may sit from the user's own row. */
const USER_MIRROR_LOOKBACK = 12;

function isRepeatedUserMirror(entries: TimelineEntry[], text: string): boolean {
  const floor = Math.max(0, entries.length - USER_MIRROR_LOOKBACK);
  for (let index = entries.length - 1; index >= floor; index -= 1) {
    const entry = entries[index];
    if (entry?.kind === "message" && entry.role === "user" && entry.text === text) {
      return true;
    }
  }
  return false;
}

export function buildTimeline(input: BuildTimelineInput): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const runsByEndOrder = input.runs.toSorted((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const runIterator = runsByEndOrder[Symbol.iterator]();
  let nextRun = runIterator.next();

  const rowsByTime = collapseAssistantRows(input.rows);
  // The latest run whose final is known, with the block that carries it. Its rows — snapshots
  // of the final, then the mirror — are judged against that text whether or not the mirror is
  // already on screen. (A holder, not a `let`: blocks are pushed from a closure.)
  const open: { final: { block: ActivityEntry; text: string } | null } = { final: null };

  const blockFor = (run: RunView, windowEnd: number): ActivityEntry => {
    const final = input.finals[run.runId]?.text;
    const windowStart = run.startedAt ?? 0;
    const hasMirror = final
      ? rowsByTime.some((row) => {
          if (row.role !== "assistant") {
            return false;
          }
          const at = row.timestamp ?? 0;
          return (
            at >= windowStart &&
            at < windowEnd &&
            isFinalMirror(stripGatewayEnvelope(textOfContent(row.content)), final)
          );
        })
      : false;
    return {
      kind: "activity",
      runId: run.runId,
      run,
      final: finalForRun(run, input.finals, hasMirror),
    };
  };
  const nextRunAt = (): number =>
    nextRun.done ? Number.POSITIVE_INFINITY : (nextRun.value?.startedAt ?? 0);
  const pushBlock = (run: RunView, windowEnd: number) => {
    const block = blockFor(run, windowEnd);
    entries.push(block);
    const final = input.finals[run.runId]?.text;
    open.final = final ? { block, text: final } : null;
  };

  for (const row of rowsByTime) {
    // Only a user's words and a bot's reply are messages. A tool's result row (the raw JSON of
    // what a tool returned) is not something the bot said — it used to render as bot speech
    // whenever a session with tool calls was reopened.
    if (row.role !== "user" && row.role !== "assistant") {
      continue;
    }
    const role = row.role;
    const at = row.timestamp ?? 0;
    const rawText = textOfContent(row.content);
    const text = stripGatewayEnvelope(rawText);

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
    // run (live capture 2026-12-20) — the mirror is dropped when an earlier user entry reads
    // identically. The run's block and reply sit between the two, so the look-back is not
    // limited to the previous entry.
    const userMirror =
      role === "user" && ENVELOPE_MARK_RE.test(rawText) && isRepeatedUserMirror(entries, text);
    // The user's next turn closes the run's window (their re-persisted mirror is not a turn).
    if (role === "user" && !userMirror) {
      open.final = null;
      if (isInternalContextText(text)) {
        continue;
      }
    }
    if (userMirror) {
      continue;
    }
    if (role === "assistant") {
      if (SILENT_REPLY_RE.test(text)) {
        continue;
      }
      const current = open.final;
      if (current) {
        if (isFinalMirror(text, current.text)) {
          // The persisted mirror: the row stands for the text from here on.
          current.block.final = null;
          open.final = null;
        } else if (isFinalSnapshot(text, current.text)) {
          continue;
        }
      }
    }
    entries.push({
      kind: "message",
      role,
      text,
      at,
      messageId: row.messageId ?? null,
      failed: role === "assistant" && isInjectedFailureRow(row),
    });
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
    for (const row of collapseAssistantRows(source.rows)) {
      // Only a user's words and a bot's reply are messages. A tool's result row (the raw JSON
      // of what a tool returned) is not something the bot said — it used to render as speech.
      if (row.role !== "user" && row.role !== "assistant") {
        continue;
      }
      const role = row.role;
      const rawText = textOfContent(row.content);
      const text =
        role === "user"
          ? stripGatewayEnvelope(stripRoomBrief(rawText))
          : stripGatewayEnvelope(rawText);
      // The brief line is the gateway's routing note, not the user's words (§8.5). Gateway-
      // written turns (subagent briefs, the silence token) never show in a room either.
      if (isInternalContextText(text) || (role === "assistant" && SILENT_REPLY_RE.test(text))) {
        continue;
      }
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
    const windowStart = run.startedAt ?? 0;
    // The member's own persisted reply of this run is the mirror (same session, same text).
    const hasMirror = input.messages.some(
      (message) =>
        message.role === "assistant" &&
        message.sessionKey === run.sessionKey &&
        message.at >= windowStart &&
        isFinalMirror(message.text, input.finals[run.runId]?.text ?? ""),
    );
    timed.push({
      at: windowStart,
      priority: 0,
      entry: {
        kind: "activity",
        runId: run.runId,
        run,
        final: finalForRun(run, input.finals, hasMirror),
      },
    });
  }
  for (const relay of input.relays) {
    timed.push({ at: relay.at, priority: 1, entry: relay });
  }
  return timed.toSorted((a, b) => a.at - b.at || a.priority - b.priority).map((item) => item.entry);
}

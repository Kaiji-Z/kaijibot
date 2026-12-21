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
  finals: Record<string, FinalMessage>;
  /** The runId currently streaming (its activity block renders live). */
  streamingRunId?: string | null;
  streamingText?: string;
};

export function buildTimeline(input: BuildTimelineInput): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const runsByEndOrder = input.runs.toSorted((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const runIterator = runsByEndOrder[Symbol.iterator]();
  let nextRun = runIterator.next();

  const rowsByTime = collapseAssistantRows(input.rows);
  for (const row of rowsByTime) {
    const role = row.role === "user" ? "user" : "assistant";
    const at = row.timestamp ?? 0;
    // Assistant rows that belong to a run come after the run's activity block; user rows and
    // orphan rows just take their place in time order.
    if (role === "assistant" && !nextRun.done) {
      const run = nextRun.value;
      if ((run.startedAt ?? 0) <= at) {
        entries.push({
          kind: "activity",
          runId: run.runId,
          run,
          final: input.finals[run.sessionKey]?.text ?? null,
        });
        nextRun = runIterator.next();
      }
    }
    const rawText = textOfContent(row.content);
    const text = stripGatewayEnvelope(rawText);
    // The gateway re-persists the sent message under its own id with the transcript envelope
    // (live capture 2026-12-20: 11 s later, after the run) — that mirror is dropped when it
    // reads identically to the user's own row.
    const prev = entries.at(-1);
    if (
      role === "user" &&
      prev?.kind === "message" &&
      prev.role === "user" &&
      prev.text === text &&
      ENVELOPE_MARK_RE.test(rawText)
    ) {
      continue;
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
    entries.push({
      kind: "activity",
      runId: run.runId,
      run,
      final: input.finals[run.sessionKey]?.text ?? null,
    });
    nextRun = runIterator.next();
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
      const role = row.role === "user" ? "user" : "assistant";
      const rawText = textOfContent(row.content);
      entries.push({
        kind: "message",
        role,
        // The brief line is the gateway's routing note, not the user's words (§8.5).
        text:
          role === "user"
            ? stripGatewayEnvelope(stripRoomBrief(rawText))
            : stripGatewayEnvelope(rawText),
        at: row.timestamp ?? 0,
        messageId: row.messageId ?? null,
        failed: role === "assistant" && isInjectedFailureRow(row),
        botId: source.botId,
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
      entry: {
        kind: "activity",
        runId: run.runId,
        run,
        final: input.finals[run.sessionKey]?.text ?? null,
      },
    });
  }
  for (const relay of input.relays) {
    timed.push({ at: relay.at, priority: 1, entry: relay });
  }
  return timed.toSorted((a, b) => a.at - b.at || a.priority - b.priority).map((item) => item.entry);
}

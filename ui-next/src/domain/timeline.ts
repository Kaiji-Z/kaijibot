import { asObject } from "../gateway/frames.ts";
import type { ChatMessageRow } from "../rpc/chat.ts";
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

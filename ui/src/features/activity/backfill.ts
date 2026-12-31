import { splitDrainedSystemEvents } from "../../../../src/shared/system-event-turn.js";
import { systemTurnOf, type RunReason } from "../../domain/run-reason.ts";
import { stripUserTurn } from "../../domain/timeline.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { GatewayRequest } from "../../rpc/agents.ts";
import type { ChatMessageRow } from "../../rpc/chat.ts";
import { fetchChatHistory } from "../../rpc/chat.ts";
import { ACTIVITY_WINDOW_MS, type ActivityEntry } from "../../state/activityBuffer.ts";
import type { AppStores } from "../../state/stores.ts";

// The history before the connection (operator 2026-12-22: the 动态 page used to start at 「从
// hh:mm 连接起」). The wall and the timeline read frames; the transcripts of the sessions touched
// in the last day are rebuilt into the same frames, so both views (and the board) show the
// turns, the tool calls and the failures that happened while no page was connected.

/** Conversations read back at most, freshest first. */
export const BACKFILL_SESSIONS = 12;
/** Rows asked per conversation (the tail). */
export const BACKFILL_ROWS = 60;

/** A run the transcript implies: the gateway's history carries no run ids, so each turn gets one
 *  that stays the same for the same rows. */
function runIdOf(sessionKey: string, turn: number): string {
  return `hist:${sessionKey}:${turn}`;
}

/** What a stored user row says of its turn: a person's words — the first line, the envelope and
 *  the per-turn context dropped (ui/src/domain/timeline.ts strips them the way every surface
 *  does), read from behind any queued `System:` block — or, for a turn the gateway started
 *  itself, the reason it did (D3). The diary's card says them as its why (D2). */
type Turn = { userText: string; system: boolean; reason: RunReason | null };

const NO_WORDS: Turn = { userText: "", system: false, reason: null };

function turnOf(row: ChatMessageRow): Turn {
  const raw = textOf(row.content);
  const system = systemTurnOf(raw);
  if (system) {
    return { userText: "", system: true, reason: system.reason };
  }
  // Real words that rode behind queued events are the person's; the block is not (the way
  // every display surface reads such a row — stripSystemEventTurn's `strip` callback).
  const { eventsBlock, body } = splitDrainedSystemEvents(raw);
  const words = stripUserTurn(eventsBlock ? body : raw);
  return { ...NO_WORDS, userText: words.split("\n", 1)[0]?.trim() ?? "" };
}

/** The words of a message's text blocks (a thought is not a reply). */
function textOf(content: unknown): string {
  if (!Array.isArray(content)) {
    return typeof content === "string" ? content : "";
  }
  return content
    .map((block) =>
      block && typeof block === "object" && (block as { type?: unknown }).type === "text"
        ? String((block as { text?: unknown }).text ?? "")
        : "",
    )
    .join("")
    .trim();
}

/**
 * The frames of one session's transcript rows, oldest first, for the turns that ENDED before
 * `cutoff` (the connection's own frames cover everything after it). A user message opens a
 * turn; the assistant rows that follow are its tool calls and its reply; the first reply that
 * is not a tool call closes it. A turn cut at the head (the tail does not reach its question)
 * still counts from its first row. A turn still open at the cut — the one the connection saw
 * live, or one that never ended — keeps its edges as wall rows but opens no run: a run that
 * never closes would read as still running.
 */
export function historyEntriesOf(
  sessionKey: string,
  rows: readonly ChatMessageRow[],
  cutoff: number,
): ActivityEntry[] {
  const entries: ActivityEntry[] = [];
  let turn = -1;
  let runId = "";
  let open = false;
  /** Where the open turn's start edge sits in `entries`, to take it back if it stays open. */
  let openStart = -1;
  /** The open turn's words (or reason), said on its tool frames too (see `openTurn`). */
  let turnSaid: Turn = NO_WORDS;
  const put = (at: number, frame: GatewayFrame) => {
    entries.push({ receivedAt: at, frame });
  };
  // `userText` is the user's words that opened the turn, one line — "" for a turn the tail cut
  // at the head; `system` and `reason` say when the gateway opened the turn itself (D3).
  // (The gateway's live start frame carries none of this; a turn read back here does.) The
  // turn's tool frames say it too: a turn left open by the tail loses its start frame below,
  // and the diary's waiting card would not know why it waits.
  const openTurn = (at: number, said: Turn) => {
    turn += 1;
    runId = runIdOf(sessionKey, turn);
    turnSaid = said;
    open = true;
    openStart = entries.length;
    put(at, {
      type: "event",
      event: "sessions.changed",
      payload: { sessionKey, phase: "start", runId, ts: at, ...turnSaid },
    });
  };
  for (const row of rows) {
    const start = row.timestamp;
    if (typeof start !== "number") {
      continue;
    }
    // The row's timestamp is where its call began; the call's own time says where it ended.
    const end = start + (typeof row.durationMs === "number" ? Math.max(0, row.durationMs) : 0);
    if (end >= cutoff) {
      break;
    }
    if (row.role === "user") {
      if (open) {
        // The reply never landed (a crash, a stop without a word): the turn is over all the same.
        put(start, {
          type: "event",
          event: "sessions.changed",
          payload: { sessionKey, phase: "end", runId, ts: start },
        });
      }
      openTurn(start, turnOf(row));
    } else if (row.role === "assistant") {
      if (!open) {
        openTurn(start, NO_WORDS);
      }
      const blocks = Array.isArray(row.content) ? row.content : [];
      for (const block of blocks) {
        if (
          !block ||
          typeof block !== "object" ||
          (block as { type?: unknown }).type !== "toolCall"
        ) {
          continue;
        }
        const call = block as { id?: unknown; name?: unknown; arguments?: unknown };
        const callId = typeof call.id === "string" ? call.id : "";
        put(start, {
          type: "event",
          event: "agent",
          payload: {
            stream: "tool",
            runId,
            sessionKey,
            ts: start,
            ...turnSaid,
            data: {
              phase: "start",
              name: typeof call.name === "string" ? call.name : "",
              toolCallId: callId,
              args: call.arguments,
            },
          },
        });
      }
      const stop = row.stopReason;
      if (!stop || stop === "toolUse") {
        continue;
      }
      const failed = stop === "error" || stop === "aborted";
      const text = textOf(row.content);
      // A reply with no words to show (a call that only thought before it was cut off) closes
      // the turn without a wall row of its own. A failed call's words are often only in its
      // error (live 2026-12-22: four rate-limited retries read 「出错」 and nothing else): the
      // wall's row says why.
      const errorMessage = typeof row.errorMessage === "string" ? row.errorMessage : undefined;
      const content = text || !errorMessage ? row.content : [{ type: "text", text: errorMessage }];
      if (text || failed) {
        const message = {
          role: "assistant",
          content,
          timestamp: end,
          durationMs: row.durationMs,
          errorMessage,
          provider: row.provider,
          model: row.model,
        };
        put(end, {
          type: "event",
          event: "chat",
          payload: {
            state: failed ? stop : "final",
            runId,
            sessionKey,
            message,
            ts: end,
          },
        });
      }
      if (!failed) {
        put(end, {
          type: "event",
          event: "sessions.changed",
          payload: { sessionKey, phase: "end", runId, ts: end },
        });
      }
      open = false;
    } else if (row.role === "toolResult") {
      if (!open || typeof row.toolCallId !== "string" || !row.toolCallId) {
        continue;
      }
      put(start, {
        type: "event",
        event: "agent",
        payload: {
          stream: "tool",
          runId,
          sessionKey,
          ts: start,
          data: { phase: "result", toolCallId: row.toolCallId, isError: row.isError === true },
        },
      });
    }
  }
  if (open && openStart >= 0) {
    entries.splice(openStart, 1);
  }
  return entries;
}

/** The sessions worth reading back: touched in the wall's day, with a transcript to read. */
export function backfillSessionsOf(
  rows: Readonly<Record<string, { key: string; updatedAt?: number; sessionId?: string }>>,
  now: number,
  limit = BACKFILL_SESSIONS,
): string[] {
  return Object.values(rows)
    .filter(
      (row) =>
        typeof row.sessionId === "string" &&
        row.sessionId &&
        typeof row.updatedAt === "number" &&
        row.updatedAt >= now - ACTIVITY_WINDOW_MS,
    )
    .toSorted((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, limit)
    .map((row) => row.key);
}

/**
 * Reads the recent conversations' tails and hands them to the activity buffer. One failure
 * (a session deleted meanwhile, a refused call) only costs that conversation; the result says
 * how many were read. When nothing at all came back the buffer is left as it was and the read
 * does not count as done — the page, which runs this once the connection is up, tries again.
 */
export async function backfillActivity(
  stores: Pick<AppStores, "bots" | "activity">,
  request: GatewayRequest,
  cutoff: number,
  now = Date.now(),
): Promise<{ sessions: number; entries: number; failed: number }> {
  const keys = backfillSessionsOf(stores.bots.getState().rows, now);
  const tails = await Promise.all(
    keys.map((sessionKey) =>
      fetchChatHistory(request, { sessionKey, limit: BACKFILL_ROWS, maxChars: 20_000 })
        .then((rows) => ({ rows: historyEntriesOf(sessionKey, rows, cutoff), failed: false }))
        .catch(() => ({ rows: [] as ActivityEntry[], failed: true })),
    ),
  );
  const failed = tails.filter((tail) => tail.failed).length;
  const sessions = keys.length;
  if (sessions > 0 && failed === sessions) {
    return { sessions, entries: 0, failed };
  }
  const entries = tails
    .flatMap((tail) => tail.rows)
    .toSorted((a, b) => a.receivedAt - b.receivedAt);
  stores.activity.backfill(entries);
  return { sessions, entries: entries.length, failed };
}

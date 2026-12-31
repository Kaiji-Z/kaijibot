import type { GatewayFrame } from "../gateway/frames.ts";

// The rolling event wall (spec 5.8): what the 动态 page shows. Not React state — a plain array
// with a version number that views subscribe to. Only the interesting edges land here (spec
// T1.3): lifecycle boundaries, tool boundaries, chat finals / errors / aborts, session row
// status changes, approval events. Cap 2000 rows AND 24 hours (§5.8), oldest dropped first.
// Newest last.

export type ActivityEntry = {
  receivedAt: number;
  frame: GatewayFrame;
};

const ACTIVITY_EVENTS: ReadonlySet<string> = new Set([
  "exec.approval.requested",
  "exec.approval.resolved",
  "plugin.approval.requested",
  "plugin.approval.resolved",
]);

/** One day — the buffer's second cap (§5.8: 上限 2000 行、24 小时). */
export const ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The edges the wall keeps from the high-volume streams; everything else is dropped whole. */
export function activityWants(frame: GatewayFrame): boolean {
  if (ACTIVITY_EVENTS.has(frame.event)) {
    return true;
  }
  if (
    frame.event !== "agent" &&
    frame.event !== "session.tool" &&
    frame.event !== "chat" &&
    frame.event !== "sessions.changed"
  ) {
    return false;
  }
  const payload = asRecord(frame.payload);
  if (!payload) {
    return false;
  }
  if (frame.event === "chat") {
    return payload.state === "final" || payload.state === "error" || payload.state === "aborted";
  }
  if (frame.event === "sessions.changed") {
    // Row status changes: a run starting or ending on the session.
    return payload.phase === "start" || payload.phase === "end";
  }
  const stream = payload.stream;
  if (stream === "tool") {
    const phase = payload.data && asRecord(payload.data)?.phase;
    // `session.tool` is the mirror every session subscriber gets for a tool edge — the only
    // copy a connection sees for a run started elsewhere (another tab, a channel; found live).
    // The wire ends a tool call with phase "result" (recorded fixture 2026-12-20); "end" is
    // kept as a defensive alias.
    return phase === "start" || phase === "result" || phase === "end";
  }
  if (stream === "lifecycle") {
    const phase = payload.data && asRecord(payload.data)?.phase;
    return phase === "start" || phase === "end" || phase === "error" || phase === "abort";
  }
  return false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/**
 * What makes two entries the same edge (D4): a tool edge is its call and its phase on its run —
 * the live copy and the transcript's copy of one call agree on those — and everything else is
 * its event, session, run, phase, id and time (the same transcript read twice gives the same
 * times; a live frame's arrival time is its own).
 */
function edgeKeyOf(entry: ActivityEntry): string {
  const frame = entry.frame;
  if (frame.type !== "event") {
    return `x|${entry.receivedAt}`;
  }
  const payload = asRecord(frame.payload);
  const data = asRecord(payload?.data);
  const runId = typeof payload?.runId === "string" ? payload.runId : "";
  const phase =
    typeof data?.phase === "string"
      ? data.phase
      : typeof payload?.phase === "string"
        ? payload.phase
        : typeof payload?.state === "string"
          ? payload.state
          : "";
  const callId = typeof data?.toolCallId === "string" ? data.toolCallId : "";
  if (callId) {
    return `${frame.event}|${runId}|${phase}|${callId}`;
  }
  const sessionKey = typeof payload?.sessionKey === "string" ? payload.sessionKey : "";
  const id = typeof payload?.id === "string" ? payload.id : "";
  return `${frame.event}|${sessionKey}|${runId}|${phase}|${id}|${entry.receivedAt}`;
}

/** When an entry's edge happened: the frame's own time when it carries one, else its arrival. */
function eventTimeOf(entry: ActivityEntry): number {
  const frame = entry.frame;
  if (frame.type === "event") {
    const ts = asRecord(frame.payload)?.ts;
    if (typeof ts === "number") {
      return ts;
    }
  }
  return entry.receivedAt;
}

export type ActivityBuffer = {
  /** Tries to append; false when the frame is not one of the edges. */
  push: (frame: GatewayFrame, receivedAt?: number) => boolean;
  /** Oldest first: the backfilled history, then what the connection brought. */
  items: () => readonly ActivityEntry[];
  version: () => number;
  /** The 「从 hh:mm 连接起」 anchor — updated on every hello (reconnects included). */
  markConnected: (at?: number) => void;
  connectAt: () => number;
  /**
   * When this page's FIRST hello came (the creation time before any). The history read is cut
   * here: what the connection brought since then is already in the buffer, and reading it again
   * from the transcripts would show every turn twice.
   */
  firstConnectAt: () => number;
  /**
   * The history before the connection (operator 2026-12-22: 动态 must show what happened before
   * the page connected), rebuilt from the sessions' transcripts. A later call — the read after
   * a reconnect (D4) — adds only what the buffer lacks, by edge (`edgeKeyOf`): the same edge
   * read twice is once, and a tool edge the connection saw live gives way to its copy from the
   * transcript (that copy is the one kept — it carries the turn's words). Entries older than
   * the wall's day are dropped as they are read.
   */
  backfill: (entries: readonly ActivityEntry[]) => void;
  /** How many history entries the buffer holds (read before the connection). */
  backfillCount: () => number;
  /**
   * The last moment the buffer covers — a live frame's time or a history entry's — for the read
   * after a reconnect or a return to the page (D4): everything after it, until the new hello,
   * was missed.
   */
  coveredUntil: () => number;
  /** Whether the history was read for this page — once is enough, also when it found nothing. */
  backfilled: () => boolean;
  subscribe: (listener: () => void) => () => void;
};

export function createActivityBuffer(limit = 2000): ActivityBuffer {
  let items: ActivityEntry[] = [];
  let history: ActivityEntry[] = [];
  let currentVersion = 0;
  let connectAtMs = Date.now();
  let firstConnectAtMs: number | null = null;
  let backfillDone = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of Array.from(listeners)) {
      listener();
    }
  };
  return {
    push(frame, receivedAt = Date.now()) {
      if (!activityWants(frame)) {
        return false;
      }
      // Both caps apply (§5.8): the 2000-row limit and the 24-hour window, whichever bites first.
      const cutoff = receivedAt - ACTIVITY_WINDOW_MS;
      items = [...items, { receivedAt, frame }]
        .filter((entry) => entry.receivedAt >= cutoff)
        .slice(-limit);
      currentVersion += 1;
      notify();
      return true;
    },
    items() {
      // The backfill is capped the same way, by the time its frames say. Oldest first, as one
      // stream (a read after a reconnect puts history between live frames).
      const cutoff = Date.now() - ACTIVITY_WINDOW_MS;
      return [...history.filter((entry) => entry.receivedAt >= cutoff), ...items].toSorted(
        (a, b) => a.receivedAt - b.receivedAt,
      );
    },
    version() {
      return currentVersion;
    },
    markConnected(at = Date.now()) {
      firstConnectAtMs ??= at;
      connectAtMs = at;
      currentVersion += 1;
      notify();
    },
    connectAt() {
      return connectAtMs;
    },
    firstConnectAt() {
      return firstConnectAtMs ?? connectAtMs;
    },
    backfill(entries) {
      // Only what the buffer lacks (D4): against what was read before and what the connection
      // brought (a read right after the hello can meet the frames of an open turn). A live edge
      // the read gives back too yields to the copy from the transcript, which carries the
      // turn's words.
      const known = new Set(history.map(edgeKeyOf));
      const added: ActivityEntry[] = [];
      const yielded = new Set<string>();
      for (const entry of entries) {
        const key = edgeKeyOf(entry);
        if (known.has(key)) {
          continue;
        }
        known.add(key);
        added.push(entry);
        yielded.add(key);
      }
      if (yielded.size > 0) {
        items = items.filter((entry) => !yielded.has(edgeKeyOf(entry)));
      }
      history = [...history, ...added].toSorted((a, b) => a.receivedAt - b.receivedAt);
      backfillDone = true;
      currentVersion += 1;
      notify();
    },
    backfillCount() {
      return history.length;
    },
    backfilled() {
      return backfillDone;
    },
    coveredUntil() {
      let last = 0;
      // By the edges' own times, not their arrivals: a frame that landed a moment after it
      // happened still says the page saw up to that earlier moment and nothing since.
      for (const entry of items) {
        const at = eventTimeOf(entry);
        if (at > last) {
          last = at;
        }
      }
      for (const entry of history) {
        const at = eventTimeOf(entry);
        if (at > last) {
          last = at;
        }
      }
      return last;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

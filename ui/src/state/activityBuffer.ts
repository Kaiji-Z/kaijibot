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
   * the page connected), rebuilt from the sessions' transcripts. A later call replaces it whole;
   * entries older than the wall's day are dropped as they are read.
   */
  backfill: (entries: readonly ActivityEntry[]) => void;
  /** How many history entries the buffer holds (read before the connection). */
  backfillCount: () => number;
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
      // The backfill is capped the same way, by the time its frames say.
      const cutoff = Date.now() - ACTIVITY_WINDOW_MS;
      return [...history.filter((entry) => entry.receivedAt >= cutoff), ...items];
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
      history = [...entries];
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
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

import type { GatewayFrame } from "../gateway/frames.ts";

// The rolling event wall (spec 9.5): what the 动态 page shows. Not React state — a plain array
// with a version number that views subscribe to. Only the interesting edges land here (spec
// T1.3): lifecycle boundaries, tool boundaries, chat finals / errors / aborts, session row
// status changes, approval events. Cap 2000, newest last.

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

/** The edges the wall keeps from the high-volume streams; everything else is dropped whole. */
export function activityWants(frame: GatewayFrame): boolean {
  if (ACTIVITY_EVENTS.has(frame.event)) {
    return true;
  }
  if (frame.event !== "agent" && frame.event !== "chat" && frame.event !== "sessions.changed") {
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
  if (stream === "lifecycle") {
    const phase = payload.data && asRecord(payload.data)?.phase;
    return phase === "start" || phase === "end" || phase === "error" || phase === "abort";
  }
  if (stream === "tool") {
    const phase = payload.data && asRecord(payload.data)?.phase;
    return phase === "start" || phase === "end";
  }
  return false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

export type ActivityBuffer = {
  /** Tries to append; false when the frame is not one of the edges. */
  push: (frame: GatewayFrame, receivedAt?: number) => boolean;
  /** Oldest first. */
  items: () => readonly ActivityEntry[];
  version: () => number;
  subscribe: (listener: () => void) => () => void;
};

export function createActivityBuffer(limit = 2000): ActivityBuffer {
  let items: ActivityEntry[] = [];
  let currentVersion = 0;
  const listeners = new Set<() => void>();
  return {
    push(frame, receivedAt = Date.now()) {
      if (!activityWants(frame)) {
        return false;
      }
      items = [...items, { receivedAt, frame }].slice(-limit);
      currentVersion += 1;
      for (const listener of Array.from(listeners)) {
        listener();
      }
      return true;
    },
    items() {
      return items;
    },
    version() {
      return currentVersion;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

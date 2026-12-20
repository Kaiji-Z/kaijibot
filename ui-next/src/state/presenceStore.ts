import type { GatewayFrame } from "../gateway/frames.ts";

// Live presence (the old dashboard-header's 连接实例 count, spec §5.9 概览): the gateway pushes
// `presence` events with a full entry snapshot; we keep the latest one. Entries identify the
// connected instances (operators, devices); the overview shows the count.

export type PresenceEntryView = {
  deviceFamily?: string;
  platform?: string;
  mode?: string;
};

export type PresenceState = {
  /** Entry count of the last presence snapshot; null until the first one arrives. */
  count: number | null;
  updatedAt: number | null;
  entries: PresenceEntryView[];
};

export const EMPTY_PRESENCE_STATE: PresenceState = {
  count: null,
  updatedAt: null,
  entries: [],
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** Folds a gateway frame into the presence state; non-presence frames are no-ops. */
export function applyPresenceFrame(state: PresenceState, frame: GatewayFrame): PresenceState {
  if (frame.event !== "presence") {
    return state;
  }
  const payload = asRecord(frame.payload);
  const list = Array.isArray(payload?.presence) ? payload.presence : [];
  const entries: PresenceEntryView[] = [];
  for (const raw of list) {
    const record = asRecord(raw);
    if (!record) {
      continue;
    }
    entries.push({
      deviceFamily: typeof record.deviceFamily === "string" ? record.deviceFamily : undefined,
      platform: typeof record.platform === "string" ? record.platform : undefined,
      mode: typeof record.mode === "string" ? record.mode : undefined,
    });
  }
  return { count: entries.length, updatedAt: Date.now(), entries };
}

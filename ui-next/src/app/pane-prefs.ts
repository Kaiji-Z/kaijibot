// The widths of the shell's two side columns and the state of the details column (spec §14.2),
// remembered per browser. A tiny external store: the shell reads it with useSyncExternalStore
// and writes it while a resize handle is dragged.

import { useSyncExternalStore } from "react";
import { asObject } from "../gateway/frames.ts";

export type PanePrefs = {
  left?: number;
  right?: number;
  /** Per tab: whether the details column stands open. Absent means the layout's default. */
  rail?: Record<string, boolean>;
};

const KEY = "kaijibot.control.panes.v1";

export const PANE_LIMITS = {
  left: { min: 240, max: 360, fallback: 280 },
  right: { min: 280, max: 440, fallback: 320 },
} as const;

export type PaneSide = keyof typeof PANE_LIMITS;

export function clampPane(side: PaneSide, value: number): number {
  const { min, max } = PANE_LIMITS[side];
  return Math.min(max, Math.max(min, Math.round(value)));
}

function widthOf(value: unknown, side: PaneSide): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? clampPane(side, value) : undefined;
}

/** What the stored record says, with anything unusable left out. */
export function parsePanePrefs(raw: string | null): PanePrefs {
  if (!raw) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  const record = asObject(parsed);
  if (!record) {
    return {};
  }
  const left = widthOf(record.left, "left");
  const right = widthOf(record.right, "right");
  const rail = asObject(record.rail);
  const railPrefs: Record<string, boolean> = {};
  for (const [tab, open] of Object.entries(rail ?? {})) {
    if (typeof open === "boolean") {
      railPrefs[tab] = open;
    }
  }
  return {
    ...(left !== undefined ? { left } : {}),
    ...(right !== undefined ? { right } : {}),
    ...(Object.keys(railPrefs).length > 0 ? { rail: railPrefs } : {}),
  };
}

function readStored(): PanePrefs {
  try {
    return parsePanePrefs(window.localStorage.getItem(KEY));
  } catch {
    return {};
  }
}

let current: PanePrefs | null = null;
const listeners = new Set<() => void>();

function get(): PanePrefs {
  if (current === null) {
    current = readStored();
  }
  return current;
}

function commit(next: PanePrefs): void {
  current = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // A full or blocked storage keeps the widths for this page only.
  }
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

export const panePrefsStore = {
  get,
  // `this: void` on record: the shell hands this method to useSyncExternalStore unbound.
  subscribe(this: void, listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  setWidth(side: PaneSide, value: number): void {
    commit({ ...get(), [side]: clampPane(side, value) });
  },
  setRail(tab: string, open: boolean): void {
    commit({ ...get(), rail: { ...get().rail, [tab]: open } });
  },
  /** Forgets the remembered widths and column states. */
  reset(): void {
    commit({});
  },
};

export function usePanePrefs(): PanePrefs {
  return useSyncExternalStore(panePrefsStore.subscribe, panePrefsStore.get, panePrefsStore.get);
}

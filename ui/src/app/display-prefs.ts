import { useSyncExternalStore } from "react";

// The Control UI's display switches, remembered per browser (the pane widths' pattern,
// ui/src/app/pane-prefs.ts). One external store: components read it with
// useSyncExternalStore and the info panel writes it.

export type DisplayPrefs = {
  /** The reply-metadata line (ⓘ) under each bot reply. */
  replyMeta: boolean;
};

export const DISPLAY_PREFS_KEY = "kaijibot.control.display.v1";

/**
 * The reply line shows by default — the operator's decision (2026-12-25), a deliberate
 * exception to the verification protocol's default-off rule (recorded in
 * docs/ACCEPTANCE.md); the switch stays, and off == pre-change behavior.
 */
export const DEFAULT_DISPLAY_PREFS: DisplayPrefs = { replyMeta: true };

/** What the stored record says, with anything unusable repaired to the default. */
export function parseDisplayPrefs(raw: string | null): DisplayPrefs {
  if (!raw) {
    return { ...DEFAULT_DISPLAY_PREFS };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_DISPLAY_PREFS };
  }
  const replyMeta =
    parsed !== null &&
    typeof parsed === "object" &&
    typeof (parsed as { replyMeta?: unknown }).replyMeta === "boolean"
      ? (parsed as { replyMeta: boolean }).replyMeta
      : DEFAULT_DISPLAY_PREFS.replyMeta;
  return { replyMeta };
}

function readStored(): DisplayPrefs {
  try {
    return parseDisplayPrefs(window.localStorage.getItem(DISPLAY_PREFS_KEY));
  } catch {
    return { ...DEFAULT_DISPLAY_PREFS };
  }
}

let current: DisplayPrefs = readStored();
const listeners = new Set<() => void>();

function commit(next: DisplayPrefs): void {
  current = next;
  try {
    window.localStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked storage keeps the choice for this page load only.
  }
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

export const displayPrefsStore = {
  get: (): DisplayPrefs => current,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  setReplyMeta: (value: boolean): void => {
    if (current.replyMeta === value) {
      return;
    }
    commit({ ...current, replyMeta: value });
  },
  /** Re-reads the stored record (a new browser session's storage under test). */
  reload: (): void => {
    current = readStored();
  },
  parse: parseDisplayPrefs,
};

/** The display switches, reactive. */
export function useDisplayPrefs(): DisplayPrefs {
  return useSyncExternalStore(displayPrefsStore.subscribe, displayPrefsStore.get);
}

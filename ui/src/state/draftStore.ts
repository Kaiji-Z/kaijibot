import { create, type StoreApi, type UseBoundStore } from "zustand";

// What the user has in hand for one conversation (spec §14.4): the words typed and the send
// mode chosen. Keyed by session key, so that one conversation's half-written message never turns
// up in another's box, and coming back finds it as it was. Kept in the browser's own storage
// (chat-parity C5, 2026-12-28): closing the page or reloading it does not lose what was typed —
// the words are back in the box when it opens again. A storage that is full or blocked keeps
// them for that page load only. The thinking level and the model are NOT drafts: the gateway
// holds them on the session row and says so through `sessions.changed`, and the composer reads
// the row.

export type ComposerDraft = {
  text: string;
  /** One of the composer's send modes; the composer owns the union and falls back on anything else. */
  mode: string;
};

export const EMPTY_DRAFT: Readonly<ComposerDraft> = Object.freeze({
  text: "",
  mode: "steer",
});

export type DraftState = {
  byKey: Record<string, ComposerDraft>;
  /** The keys in the order they were last written; the first leave when the map is full. */
  order: string[];
  /**
   * How many times each conversation's box was asked for the keyboard (chat-parity C2): the
   * page fills the box with a message's words, and the composer — the owner of the field —
   * focuses it on each new ask. A count, not a flag: asking again must be seen again.
   */
  focusAsk: Record<string, number>;
  patch: (sessionKey: string, partial: Partial<ComposerDraft>) => void;
  /** Ask the conversation's composer for the keyboard. */
  askFocus: (sessionKey: string) => void;
};

/** Conversations with something in hand that are kept at once. */
export const MAX_DRAFTS = 40;

/** Where the browser keeps them (the display switches' pattern, ui/src/app/display-prefs.ts). */
export const DRAFTS_KEY = "kaijibot.control.drafts.v1";

/** What the storage holds of the drafts: the words and the order; the keyboard asks are of the moment. */
export type StoredDrafts = Pick<DraftState, "byKey" | "order">;

export function draftOf(state: Pick<DraftState, "byKey">, sessionKey: string): ComposerDraft {
  return state.byKey[sessionKey] ?? EMPTY_DRAFT;
}

/** The conversation's focus asks so far; 0 until the first. */
export function focusAskOf(state: Pick<DraftState, "focusAsk">, sessionKey: string): number {
  return state.focusAsk[sessionKey] ?? 0;
}

/**
 * What the stored record says, with anything unusable left out (exported for the tests). A
 * draft is kept when its words are a string; a send mode that is not a string is the
 * composer's own. A name in `order` that is not a kept conversation's is dropped, and a kept
 * conversation the order does not name goes to its end.
 */
export function parseDrafts(raw: string | null): StoredDrafts {
  if (!raw) {
    return { byKey: {}, order: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { byKey: {}, order: [] };
  }
  if (parsed === null || typeof parsed !== "object") {
    return { byKey: {}, order: [] };
  }
  const record = parsed as { byKey?: unknown; order?: unknown };
  const byKey: Record<string, ComposerDraft> = {};
  if (record.byKey !== null && typeof record.byKey === "object") {
    for (const [key, value] of Object.entries(record.byKey as Record<string, unknown>)) {
      if (value === null || typeof value !== "object") {
        continue;
      }
      const text = (value as { text?: unknown }).text;
      if (typeof text !== "string") {
        continue;
      }
      const mode = (value as { mode?: unknown }).mode;
      byKey[key] = { text, mode: typeof mode === "string" ? mode : EMPTY_DRAFT.mode };
    }
  }
  const order: string[] = [];
  if (Array.isArray(record.order)) {
    for (const key of record.order) {
      if (typeof key === "string" && key in byKey && !order.includes(key)) {
        order.push(key);
      }
    }
  }
  for (const key of Object.keys(byKey)) {
    if (!order.includes(key)) {
      order.push(key);
    }
  }
  return { byKey, order };
}

function readStored(): StoredDrafts {
  try {
    return parseDrafts(globalThis.localStorage?.getItem(DRAFTS_KEY) ?? null);
  } catch {
    return { byKey: {}, order: [] };
  }
}

/** The drafts as the storage keeps them: a box emptied back to the composer's own mode is nothing. */
function storedOf(state: StoredDrafts): StoredDrafts {
  const byKey: Record<string, ComposerDraft> = {};
  for (const [key, draft] of Object.entries(state.byKey)) {
    if (draft.text !== "" || draft.mode !== EMPTY_DRAFT.mode) {
      byKey[key] = { text: draft.text, mode: draft.mode };
    }
  }
  return { byKey, order: state.order.filter((key) => key in byKey) };
}

function writeStored(state: StoredDrafts): void {
  try {
    globalThis.localStorage?.setItem(DRAFTS_KEY, JSON.stringify(storedOf(state)));
  } catch {
    // A full or blocked storage keeps the words for this page load only.
  }
}

/** Pure (exported for the tests): one conversation's draft takes `partial`; the oldest leave past the cap. */
export function patchDraft(
  state: DraftState,
  sessionKey: string,
  partial: Partial<ComposerDraft>,
): DraftState {
  const order = [...state.order.filter((key) => key !== sessionKey), sessionKey];
  const byKey: Record<string, ComposerDraft> = {
    ...state.byKey,
    [sessionKey]: { ...draftOf(state, sessionKey), ...partial },
  };
  while (order.length > MAX_DRAFTS) {
    const oldest = order.shift();
    if (oldest === undefined) {
      break;
    }
    delete byKey[oldest];
  }
  return { ...state, byKey, order };
}

export function createDraftStore(): UseBoundStore<StoreApi<DraftState>> {
  return create<DraftState>()((set, get) => ({
    ...readStored(),
    focusAsk: {},
    patch: (sessionKey, partial) => {
      set((state) => patchDraft(state, sessionKey, partial));
      writeStored(get());
    },
    askFocus: (sessionKey) => {
      set((state) => ({
        ...state,
        focusAsk: { ...state.focusAsk, [sessionKey]: focusAskOf(state, sessionKey) + 1 },
      }));
    },
  }));
}

import { create, type StoreApi, type UseBoundStore } from "zustand";

// What the user has in hand for one conversation (spec §14.4): the words typed and the send
// mode chosen. Keyed by session key, so that one conversation's half-written message never turns
// up in another's box, and coming back finds it as it was. In memory only — nothing typed is
// written anywhere. The thinking level and the model are NOT drafts: the gateway holds them on
// the session row and says so through `sessions.changed`, and the composer reads the row.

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
  patch: (sessionKey: string, partial: Partial<ComposerDraft>) => void;
};

/** Conversations with something in hand that are kept at once. */
export const MAX_DRAFTS = 40;

export function draftOf(state: Pick<DraftState, "byKey">, sessionKey: string): ComposerDraft {
  return state.byKey[sessionKey] ?? EMPTY_DRAFT;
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
  return create<DraftState>()((set) => ({
    byKey: {},
    order: [],
    patch: (sessionKey, partial) => {
      set((state) => patchDraft(state, sessionKey, partial));
    },
  }));
}

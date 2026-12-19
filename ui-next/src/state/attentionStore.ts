import type { AttentionItem } from "../domain/types.ts";
import { asObject, type GatewayFrame } from "../gateway/frames.ts";

// The “Needs you” list (spec 9.5). The registry that produces the entries is a gateway addition
// (spec 8.2, built in T3.1); the store already speaks the shapes the spec fixes: the snapshot
// from `attention.list` and the per-item changes of `attention.changed`. The exact
// `attention.changed` payload gets pinned when T3.1 lands the method — the reasons here
// (`added` / `updated` / `removed` / `bulk`) follow spec 8.2's wording and are the place to
// adjust, in one pure function.

export type AttentionState = {
  items: AttentionItem[];
  /** newest first (spec 5.5). */
  loaded: boolean;
};

export const EMPTY_ATTENTION_STATE: AttentionState = {
  items: [],
  loaded: false,
};

function upsert(items: AttentionItem[], item: AttentionItem): AttentionItem[] {
  const index = items.findIndex((existing) => existing.id === item.id);
  if (index < 0) {
    return [item, ...items];
  }
  const next = [...items];
  next[index] = item;
  return next;
}

export function applyAttentionList(state: AttentionState, items: AttentionItem[]): AttentionState {
  return { items, loaded: true };
}

export type AttentionChangedPayload = {
  reason?: "added" | "updated" | "removed" | "bulk" | string;
  item?: AttentionItem;
  items?: AttentionItem[];
  id?: string;
};

export function applyAttentionEvent(
  state: AttentionState,
  payload: AttentionChangedPayload,
): AttentionState {
  switch (payload.reason) {
    case "added":
    case "updated":
      return payload.item ? { ...state, items: upsert(state.items, payload.item) } : state;
    case "removed":
      return payload.id
        ? { ...state, items: state.items.filter((item) => item.id !== payload.id) }
        : state;
    case "bulk":
      return Array.isArray(payload.items) ? { ...state, items: payload.items } : state;
    default:
      return state;
  }
}

export function applyAttentionFrame(state: AttentionState, frame: GatewayFrame): AttentionState {
  if (frame.event !== "attention.changed") {
    return state;
  }
  const payload = asObject(frame.payload) as AttentionChangedPayload | null;
  return payload ? applyAttentionEvent(state, payload) : state;
}

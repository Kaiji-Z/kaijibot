import type { AttentionItem } from "../domain/types.ts";
import { asObject, type GatewayFrame } from "../gateway/frames.ts";
import { mapAttentionItem } from "../rpc/attention.ts";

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
  /** N4 (.goal/SPEC-needs-you-activity.md §3): the last pull of the list was refused, with its
   *  words — the inbox says 没拿到清单 and offers a retry instead of loading for good. Cleared
   *  by the next pull that succeeds. */
  error: string | null;
  /** The gateway has no attention.list (an older version): 不支持, not an empty list. */
  unsupported: boolean;
  /** N4: a hello found open decisions gone with a gateway that had restarted — 「重启时有 N 件
   *  没等到你，已失效」 — until the reader lets it go. */
  stale: { count: number; at: number } | null;
};

export const EMPTY_ATTENTION_STATE: AttentionState = {
  items: [],
  loaded: false,
  error: null,
  unsupported: false,
  stale: null,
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

/** A list that arrived: the truth as of now, and whatever an earlier pull got wrong is gone. */
export function applyAttentionList(state: AttentionState, items: AttentionItem[]): AttentionState {
  return { ...state, items, loaded: true, error: null };
}

export type AttentionChangedPayload = {
  reason?: "added" | "updated" | "removed" | "bulk" | string;
  /** Raw gateway-shaped item (`createdAtMs`) — mapped through `mapAttentionItem` on arrival. */
  item?: unknown;
  items?: unknown[];
  id?: string;
};

export function applyAttentionEvent(
  state: AttentionState,
  payload: AttentionChangedPayload,
): AttentionState {
  switch (payload.reason) {
    case "added":
    case "updated":
    // The gateway's own reasons for a handled item (T3.1): the item arrives with its new
    // status, so both are updates — they move the card into “已处理”.
    case "acknowledged":
    case "resolved": {
      const item = payload.item === undefined ? null : mapAttentionItem(payload.item);
      return item ? { ...state, items: upsert(state.items, item) } : state;
    }
    case "removed":
      // The wire shape is `{ item, reason }` (AttentionChangedEventSchema) — the emitter
      // sends the whole item, so read the id off it; a bare `id` spelling is kept as the
      // fallback it always was.
      return payload.item && typeof payload.item === "object" && "id" in payload.item
        ? {
            ...state,
            items: state.items.filter((item) => item.id !== (payload.item as { id?: unknown }).id),
          }
        : payload.id
          ? { ...state, items: state.items.filter((item) => item.id !== payload.id) }
          : state;
    case "bulk": {
      if (!Array.isArray(payload.items)) {
        return state;
      }
      const items = payload.items
        .map((item) => mapAttentionItem(item))
        .filter((item): item is AttentionItem => item !== null);
      return { ...state, items };
    }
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

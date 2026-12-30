import { isDecision } from "../domain/attention-kinds.ts";
import type { AttentionItem } from "../domain/types.ts";

// N4 (.goal/SPEC-needs-you-activity.md §3): what a hello says about the decisions that were
// open the last time the page looked. The gateway keeps the pending ones in memory — a restart
// takes them away — while a decision made on another screen leaves them on the list, handled.
// So 「重启时有 N 件没等到你，已失效」 stands only when the gateway started after they were seen;
// a gateway that was up all along removed them itself, and there is nothing to tell. The record
// lives in localStorage so it survives the reload a restart often comes with.

export type DecisionRecordSchema = {
  /** The decisions last seen open, by id, with the time each was first seen. */
  open: Record<string, { seenAt: number }>;
  /** Set when a hello found open decisions gone with a gateway that had restarted. */
  stale: { count: number; at: number } | null;
};

export const EMPTY_RECORD: DecisionRecordSchema = { open: {}, stale: null };

export const STORAGE_KEY = "kaijibot.attention.decisions";

/** What the hello has to tell about the decisions that were open and are not on the list now:
 *  a count when the gateway restarted since they were seen, nothing otherwise. `null` uptime
 *  says nothing — a restart cannot be told from a decision made elsewhere. */
export function decideStale(
  record: DecisionRecordSchema,
  items: readonly AttentionItem[],
  gatewayStartedAt: number | null,
  now: number,
): { count: number; at: number } | null {
  const onList = new Set(items.map((item) => item.id));
  const gone = Object.entries(record.open).filter(([id]) => !onList.has(id));
  const lostToRestart =
    gatewayStartedAt === null ? [] : gone.filter(([, mark]) => gatewayStartedAt > mark.seenAt);
  if (lostToRestart.length === 0) {
    return record.stale;
  }
  return { count: lostToRestart.length, at: now };
}

/** The record as of this list: the decisions open now, each with the time it was first seen;
 *  everything else is dropped — handled, gone or a notice. */
export function nextRecord(
  record: DecisionRecordSchema,
  items: readonly AttentionItem[],
  now: number,
): DecisionRecordSchema {
  const open: DecisionRecordSchema["open"] = {};
  for (const item of items) {
    if (item.status !== "open" || !isDecision(item.kind)) {
      continue;
    }
    open[item.id] = { seenAt: record.open[item.id]?.seenAt ?? now };
  }
  return { open, stale: record.stale };
}

function isMark(value: unknown): value is { seenAt: number } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { seenAt?: unknown }).seenAt === "number" &&
    Number.isFinite((value as { seenAt: number }).seenAt)
  );
}

function isStale(value: unknown): value is { count: number; at: number } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { count?: unknown }).count === "number" &&
    typeof (value as { at?: unknown }).at === "number"
  );
}

function isRecord(value: unknown): value is DecisionRecordSchema {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { open, stale } = value as { open?: unknown; stale?: unknown };
  if (typeof open !== "object" || open === null || Array.isArray(open)) {
    return false;
  }
  if (!Object.values(open).every(isMark)) {
    return false;
  }
  return stale === null || isStale(stale);
}

/** The record as it was left; anything that is not the shape reads as the empty record — it
 *  is dropped rather than trusted. A storage that cannot be read is the same. */
export function loadRecord(
  storage: Pick<Storage, "getItem"> | null = safeStorage(),
): DecisionRecordSchema {
  if (!storage) {
    return EMPTY_RECORD;
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return EMPTY_RECORD;
    }
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : EMPTY_RECORD;
  } catch {
    return EMPTY_RECORD;
  }
}

export function saveRecord(
  record: DecisionRecordSchema,
  storage: Pick<Storage, "setItem"> | null = safeStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(record));
  } catch {
    // A full or refused storage keeps the record in memory for this page only.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

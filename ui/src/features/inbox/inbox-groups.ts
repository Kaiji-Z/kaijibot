import {
  COMPLETION_KINDS as DOMAIN_COMPLETION_KINDS,
  ERROR_KINDS as DOMAIN_ERROR_KINDS,
} from "../../domain/attention-kinds.ts";
import type { AttentionItem, AttentionKind } from "../../domain/types.ts";
import { MUST_HANDLE_KINDS, sortOpenAttention } from "./attention-actions.ts";

// The inbox's groups (spec §5.5, §14.3). “等你处理” comes first, with the kinds that need a
// decision before the notices; “已处理” is what was acknowledged or resolved within a day. Pure
// functions: the page's cards, the selector column and the details column all read these.

export const DONE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The kinds in the order the selector lists them: decisions first, then the notices. */
export const KIND_ORDER: readonly AttentionKind[] = [
  "approval.exec",
  "approval.plugin",
  "pairing",
  "question",
  "run.error",
  "handoff.done",
  "run.done",
];

/** Open items in display order, and the handled ones of the last day (newest first). */
export function splitAttention(
  items: readonly AttentionItem[],
  now: number = Date.now(),
): { open: AttentionItem[]; done: AttentionItem[] } {
  return {
    open: sortOpenAttention(items.filter((item) => item.status === "open")),
    done: items
      .filter((item) => item.status !== "open" && now - item.updatedAt <= DONE_WINDOW_MS)
      .toSorted((a, b) => b.updatedAt - a.updatedAt),
  };
}

export type AttentionGroup = {
  kind: AttentionKind;
  items: AttentionItem[];
};

/** The open items by kind — must-handle kinds first, newest first inside a kind, empty kinds
 *  left out. A kind this build does not know still gets its group, at the end. */
export function groupOpenAttention(open: readonly AttentionItem[]): AttentionGroup[] {
  const byKind = new Map<AttentionKind, AttentionItem[]>();
  for (const item of open) {
    const list = byKind.get(item.kind);
    if (list) {
      list.push(item);
    } else {
      byKind.set(item.kind, [item]);
    }
  }
  const rank = (kind: AttentionKind): number => {
    const index = KIND_ORDER.indexOf(kind);
    return index === -1 ? KIND_ORDER.length : index;
  };
  return [...byKind.entries()]
    .map(([kind, items]) => ({ kind, items: items.toSorted((a, b) => b.createdAt - a.createdAt) }))
    .toSorted((a, b) => rank(a.kind) - rank(b.kind));
}

/** The i18n key of a kind's short name (the selector's group title, the counts in the details). */
export function kindLabelKey(kind: AttentionKind): string {
  switch (kind) {
    case "approval.exec":
      return "inbox.kind.approvalExec";
    case "approval.plugin":
      return "inbox.kind.approvalPlugin";
    case "pairing":
      return "inbox.kind.pairing";
    case "question":
      return "inbox.kind.question";
    case "run.error":
      return "inbox.kind.runError";
    case "handoff.done":
      return "inbox.kind.handoffDone";
    case "run.done":
      return "inbox.kind.runDone";
    default:
      return "card.title.runError";
  }
}

/** A kind that needs the user's own decision (as opposed to one they can just confirm). */
export function isMustHandle(kind: AttentionKind): boolean {
  return MUST_HANDLE_KINDS.has(kind);
}

// N1 (.goal/SPEC-needs-you-activity.md §3, operator decisions 3 and 7): what is open splits
// three ways. The decisions wait for the user and are the only thing the badge counts. A failed
// run waits for no decision — it is pushed, stands in its own group and is pointed at with a
// dot without a number. A completion notice is folded away under 「今天完成」 until the diary
// stream takes it over. The kind sets live in the domain (attention-kinds.ts) — the restart
// check of N4 reads them without going through the inbox.

/** The kinds that stand in the errors group. */
export const ERROR_KINDS: ReadonlySet<AttentionKind> = DOMAIN_ERROR_KINDS;

/** The completion notices: things that went fine and only want a 「知道了」. */
export const COMPLETION_KINDS: ReadonlySet<AttentionKind> = DOMAIN_COMPLETION_KINDS;

export type OpenPartition = {
  decisions: AttentionItem[];
  errors: AttentionItem[];
  completions: AttentionItem[];
};

/** The open items three ways. `open` is already in display order (splitAttention); each part
 *  keeps that order. A kind this build does not know stays with the decisions, so it is never
 *  lost — it is shown and counted rather than filed as a notice. */
export function partitionOpen(open: readonly AttentionItem[]): OpenPartition {
  const decisions: AttentionItem[] = [];
  const errors: AttentionItem[] = [];
  const completions: AttentionItem[] = [];
  for (const item of open) {
    if (ERROR_KINDS.has(item.kind)) {
      errors.push(item);
    } else if (COMPLETION_KINDS.has(item.kind)) {
      completions.push(item);
    } else {
      decisions.push(item);
    }
  }
  return { decisions, errors, completions };
}

/** What the tab shows: the number of open decisions and whether any run has failed. Notices
 *  that are not open any more count for nothing. */
export function attentionBadgeOf(items: readonly AttentionItem[]): {
  decisions: number;
  errors: number;
} {
  const { decisions, errors } = partitionOpen(items.filter((item) => item.status === "open"));
  return { decisions: decisions.length, errors: errors.length };
}

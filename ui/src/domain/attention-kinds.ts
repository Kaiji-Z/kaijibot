import type { AttentionKind } from "./types.ts";

// How the attention kinds sort (N1, .goal/SPEC-needs-you-activity.md §3). A decision waits for
// the user — an approval, a pairing, a question; a notice only wants a glance — a failed run,
// a completed run, a finished handoff. The groups of the inbox, the badge, the home strip and
// the restart check (N4) all read these sets; a kind this build does not know is a decision,
// so it is shown and counted rather than filed away as a notice.

/** The kinds that stand in the errors group. */
export const ERROR_KINDS: ReadonlySet<AttentionKind> = new Set(["run.error"]);

/** The completion notices: things that went fine and only want a 「知道了」. */
export const COMPLETION_KINDS: ReadonlySet<AttentionKind> = new Set(["run.done", "handoff.done"]);

/** Every notice kind; an ack is for these alone — approvals refuse it. */
export const NOTICE_KINDS: ReadonlySet<AttentionKind> = new Set([
  "run.error",
  "run.done",
  "handoff.done",
]);

export function isNotice(kind: AttentionKind): boolean {
  return NOTICE_KINDS.has(kind);
}

export function isDecision(kind: AttentionKind): boolean {
  return !NOTICE_KINDS.has(kind);
}

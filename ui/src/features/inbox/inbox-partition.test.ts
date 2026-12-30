import { describe, expect, it } from "vitest";
import type { AttentionItem } from "../../domain/types.ts";
import { attentionBadgeOf, partitionOpen } from "./inbox-groups.ts";

// N1 (.goal/SPEC-needs-you-activity.md §3, operator decisions 3 and 7): what is open splits
// three ways — the decisions waiting (approvals, questions, pairings), the failed runs and the
// completion notices. The badge counts the decisions only and points at the errors with a dot.

const NOW = 1_700_000_000_000;

function item(
  id: string,
  kind: AttentionItem["kind"],
  status: AttentionItem["status"] = "open",
  at: number = NOW,
): AttentionItem {
  return { id, kind, status, createdAt: at, updatedAt: at, detail: {} };
}

describe("partitionOpen", () => {
  it("splits the open items into decisions, errors and completion notices", () => {
    const { decisions, errors, completions } = partitionOpen([
      item("run.error:r1", "run.error", "open", NOW - 1_000),
      item("question:q1", "question", "open", NOW - 2_000),
      item("run.done:d1", "run.done", "open", NOW - 3_000),
      item("approval.exec:ap1", "approval.exec", "open", NOW - 4_000),
      item("pairing:p1", "pairing", "open", NOW - 5_000),
      item("handoff.done:h1", "handoff.done", "open", NOW - 6_000),
      item("approval.plugin:pl1", "approval.plugin", "open", NOW - 7_000),
    ]);
    // Decisions keep the inbox order: the kinds that need one first, newest first inside.
    expect(decisions.map((entry) => entry.id)).toEqual([
      "question:q1",
      "approval.exec:ap1",
      "pairing:p1",
      "approval.plugin:pl1",
    ]);
    expect(errors.map((entry) => entry.id)).toEqual(["run.error:r1"]);
    expect(completions.map((entry) => entry.id)).toEqual(["run.done:d1", "handoff.done:h1"]);
  });

  it("a kind this build does not know counts as a decision, so it is never lost", () => {
    const { decisions, errors, completions } = partitionOpen([
      item("future:x1", "future.kind" as AttentionItem["kind"]),
    ]);
    expect(decisions.map((entry) => entry.id)).toEqual(["future:x1"]);
    expect(errors).toEqual([]);
    expect(completions).toEqual([]);
  });
});

describe("attentionBadgeOf", () => {
  it("counts open decisions and open errors, and nothing else", () => {
    expect(
      attentionBadgeOf([
        item("approval.exec:ap1", "approval.exec"),
        item("question:q1", "question"),
        item("run.error:r1", "run.error"),
        item("run.error:r0", "run.error", "acknowledged"),
        item("run.done:d1", "run.done"),
        item("pairing:p0", "pairing", "resolved"),
      ]),
    ).toEqual({ decisions: 2, errors: 1 });
  });

  it("an empty list is no badge and no dot", () => {
    expect(attentionBadgeOf([])).toEqual({ decisions: 0, errors: 0 });
  });
});

import { describe, expect, it } from "vitest";
import type { AttentionItem } from "../../domain/types.ts";
import {
  DONE_WINDOW_MS,
  groupOpenAttention,
  kindLabelKey,
  splitAttention,
} from "./inbox-groups.ts";

// The inbox's groups (spec §5.5, §14.3) as pure functions: what is open (decisions before
// notices, newest first inside a group), what counts as handled, and how the selector lists
// the kinds.

const NOW = 1_700_000_000_000;

function item(
  id: string,
  kind: AttentionItem["kind"],
  at: number,
  extra: Partial<AttentionItem> = {},
): AttentionItem {
  return { id, kind, status: "open", createdAt: at, updatedAt: at, detail: {}, ...extra };
}

describe("splitAttention", () => {
  it("the open items come with what needs a decision ahead of the notices", () => {
    const { open, done } = splitAttention(
      [
        item("notice-new", "run.error", NOW - 10),
        item("must-old", "question", NOW - 500),
        item("must-new", "approval.exec", NOW - 20),
        item("done-a", "run.done", NOW - 2000, { status: "resolved" }),
      ],
      NOW,
    );
    expect(open.map((entry) => entry.id)).toEqual(["must-new", "must-old", "notice-new"]);
    expect(done.map((entry) => entry.id)).toEqual(["done-a"]);
  });

  it("handled items stay for a day, newest first; older ones are let go", () => {
    const { done } = splitAttention(
      [
        item("done-old", "run.error", NOW - DONE_WINDOW_MS - 5, { status: "acknowledged" }),
        item("done-b", "run.error", NOW - 1000, { status: "acknowledged" }),
        item("done-a", "run.done", NOW - 2000, { status: "resolved" }),
        item("done-edge", "run.done", NOW - DONE_WINDOW_MS, { status: "acknowledged" }),
      ],
      NOW,
    );
    expect(done.map((entry) => entry.id)).toEqual(["done-b", "done-a", "done-edge"]);
  });
});

describe("groupOpenAttention", () => {
  it("groups by kind — decisions before notices, newest first inside a kind, empty kinds left out", () => {
    const groups = groupOpenAttention([
      item("q1", "question", NOW - 900),
      item("e1", "run.error", NOW - 50),
      item("x2", "approval.exec", NOW - 10),
      item("x1", "approval.exec", NOW - 400),
      item("d1", "run.done", NOW - 5),
    ]);
    expect(groups.map((group) => group.kind)).toEqual([
      "approval.exec",
      "question",
      "run.error",
      "run.done",
    ]);
    expect(groups[0]?.items.map((entry) => entry.id)).toEqual(["x2", "x1"]);
  });

  it("a kind this build does not know still gets its group, at the end", () => {
    const groups = groupOpenAttention([
      item("z1", "run.error", NOW - 5),
      { ...item("u1", "run.error", NOW - 1), kind: "something.new" as AttentionItem["kind"] },
    ]);
    expect(groups.map((group) => group.kind)).toEqual(["run.error", "something.new"]);
    expect(kindLabelKey("something.new" as AttentionItem["kind"])).toBe("card.title.runError");
  });
});

describe("kindLabelKey", () => {
  it("every kind has a name of its own", () => {
    expect(kindLabelKey("approval.exec")).toBe("inbox.kind.approvalExec");
    expect(kindLabelKey("approval.plugin")).toBe("inbox.kind.approvalPlugin");
    expect(kindLabelKey("pairing")).toBe("inbox.kind.pairing");
    expect(kindLabelKey("question")).toBe("inbox.kind.question");
    expect(kindLabelKey("run.error")).toBe("inbox.kind.runError");
    expect(kindLabelKey("handoff.done")).toBe("inbox.kind.handoffDone");
    expect(kindLabelKey("run.done")).toBe("inbox.kind.runDone");
  });
});

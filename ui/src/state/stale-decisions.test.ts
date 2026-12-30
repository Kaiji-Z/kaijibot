import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AttentionItem } from "../domain/types.ts";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  DecisionRecordSchema,
  decideStale,
  EMPTY_RECORD,
  loadRecord,
  nextRecord,
  saveRecord,
  STORAGE_KEY,
} from "./stale-decisions.ts";

// N4 (.goal/SPEC-needs-you-activity.md §3): what a hello says about the decisions that were
// open the last time the page looked. The gateway keeps them in memory — a restart takes the
// pending ones away — while a decision made on another screen leaves them on the list, handled.
// So 「重启时有 N 件没等到你，已失效」 stands only when the gateway started after they were seen;
// a gateway that was up all along removed them itself, and there is nothing to tell.

function item(id: string, status: AttentionItem["status"] = "open", kind = "approval.exec") {
  return {
    id,
    kind: kind as AttentionItem["kind"],
    status,
    createdAt: 1,
    updatedAt: 1,
    detail: {},
  } satisfies AttentionItem;
}

describe("decideStale", () => {
  it("a gateway that started after they were seen: the open decisions it no longer has are 已失效", () => {
    const record: DecisionRecordSchema = {
      open: { "approval.exec:a": { seenAt: 1_000 }, "question:q": { seenAt: 2_000 } },
      stale: null,
    };
    const stale = decideStale(record, [], 5_000, 10_000);
    expect(stale).toEqual({ count: 2, at: 10_000 });
  });

  it("a gateway that was up all along removed them itself — handled elsewhere, nothing to say", () => {
    const record: DecisionRecordSchema = {
      open: { "approval.exec:a": { seenAt: 5_000 } },
      stale: null,
    };
    expect(decideStale(record, [], 500, 10_000)).toBeNull();
  });

  it("an unknown uptime says nothing: a restart cannot be told from a decision elsewhere", () => {
    const record: DecisionRecordSchema = {
      open: { "approval.exec:a": { seenAt: 5_000 } },
      stale: null,
    };
    expect(decideStale(record, [], null, 10_000)).toBeNull();
  });

  it("decisions still on the list — open or handled — are not 已失效", () => {
    const record: DecisionRecordSchema = {
      open: { "approval.exec:a": { seenAt: 1_000 }, "question:q": { seenAt: 1_000 } },
      stale: null,
    };
    expect(
      decideStale(record, [item("approval.exec:a"), item("question:q", "resolved")], 5_000, 10_000),
    ).toBeNull();
  });

  it("only part of them gone: the count is the part", () => {
    const record: DecisionRecordSchema = {
      open: {
        "approval.exec:a": { seenAt: 1_000 },
        "question:q": { seenAt: 1_000 },
        "pairing:p": { seenAt: 1_000 },
      },
      stale: null,
    };
    expect(decideStale(record, [item("pairing:p")], 5_000, 10_000)).toEqual({
      count: 2,
      at: 10_000,
    });
  });

  it("notices never count — a failed run or a completion is not a decision waiting", () => {
    const record: DecisionRecordSchema = { open: {}, stale: null };
    expect(decideStale(record, [], 5_000, 10_000)).toBeNull();
    const next = nextRecord(
      record,
      [item("run.error:r", "open", "run.error"), item("run.done:d", "open", "run.done")],
      7_000,
    );
    expect(next.open).toEqual({});
  });

  it("a restart seen twice is told once: the notice already standing stays as it was", () => {
    const record: DecisionRecordSchema = { open: {}, stale: { count: 3, at: 4_000 } };
    expect(decideStale(record, [], 5_000, 10_000)).toEqual({ count: 3, at: 4_000 });
  });
});

describe("nextRecord", () => {
  it("keeps the decisions open now, with the time each was first seen; drops the rest", () => {
    const record: DecisionRecordSchema = {
      open: {
        "approval.exec:a": { seenAt: 1_000 },
        "question:q": { seenAt: 1_000 },
        "pairing:p": { seenAt: 1_000 },
      },
      stale: null,
    };
    const next = nextRecord(
      record,
      [
        item("approval.exec:a"),
        item("question:q", "resolved"),
        item("run.error:r", "open", "run.error"),
      ],
      8_000,
    );
    expect(next.open).toEqual({ "approval.exec:a": { seenAt: 1_000 } });
    expect(next.stale).toBeNull();
  });

  it("a new open decision is marked with now", () => {
    const next = nextRecord(EMPTY_RECORD, [item("approval.exec:new", "open", "question")], 8_000);
    expect(next.open).toEqual({ "approval.exec:new": { seenAt: 8_000 } });
  });

  it("an unknown kind counts as a decision — it is shown and waited for, never lost quietly", () => {
    const next = nextRecord(EMPTY_RECORD, [item("future:thing:1", "open", "something.new")], 8_000);
    expect(next.open).toEqual({ "future:thing:1": { seenAt: 8_000 } });
  });
});

describe("the record in localStorage", () => {
  let local: InstalledStorage;
  beforeEach(() => {
    local = installFakeStorage("localStorage");
  });
  afterEach(() => {
    local.restore();
  });

  it("round-trips; an empty or broken store reads as the empty record", () => {
    expect(loadRecord(local.storage)).toEqual(EMPTY_RECORD);
    saveRecord(
      { open: { "approval.exec:a": { seenAt: 3 } }, stale: { count: 1, at: 4 } },
      local.storage,
    );
    expect(loadRecord(local.storage)).toEqual({
      open: { "approval.exec:a": { seenAt: 3 } },
      stale: { count: 1, at: 4 },
    });
    local.storage.setItem(STORAGE_KEY, "{not json");
    expect(loadRecord(local.storage)).toEqual(EMPTY_RECORD);
    local.storage.setItem(STORAGE_KEY, JSON.stringify({ open: "nope" }));
    expect(loadRecord(local.storage)).toEqual(EMPTY_RECORD);
  });

  it("a record that is not the shape is dropped rather than trusted", () => {
    local.storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ open: { x: { seenAt: "yesterday" } }, stale: null }),
    );
    expect(loadRecord(local.storage)).toEqual(EMPTY_RECORD);
  });

  it("no storage at all is the empty record, and saving is harmless", () => {
    expect(loadRecord(null)).toEqual(EMPTY_RECORD);
    expect(() => saveRecord(EMPTY_RECORD, null)).not.toThrow();
  });
});

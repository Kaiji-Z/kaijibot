import { describe, expect, it } from "vitest";
import {
  categoryLabelKey,
  patchActivityParams,
  readActivityParams,
  sameActivityParams,
  WALL_CATEGORIES,
  writeActivityParams,
} from "./activity-params.ts";

// The 动态 tab keeps its view, its filters and what the details column is about in the address
// (spec §14.1, §14.3), so a link, a reload and the back button all land on the same view. Since
// 2026-12-22 the plain address is the board (operator: 动态 like a kanban); a link that names a
// row still lands on the wall, where a row belongs.

const BOARD = { view: "board", category: "*", bot: "*", row: null, run: null } as const;
const WALL = { view: "wall", category: "*", bot: "*", row: null, run: null } as const;

describe("readActivityParams", () => {
  it("the plain address is the board with everything in it", () => {
    expect(readActivityParams({})).toEqual(BOARD);
  });

  it("reads the view, the category, the bot and what is picked", () => {
    expect(readActivityParams({ view: "timeline", cat: "tool", bot: "writer", run: "r1" })).toEqual(
      { view: "timeline", category: "tool", bot: "writer", row: null, run: "r1" },
    );
    // A link that names a row is a link to the wall, whatever it says of the view.
    expect(readActivityParams({ cat: "error", bot: "main", row: "w5-0" })).toEqual({
      view: "wall",
      category: "error",
      bot: "main",
      row: "w5-0",
      run: null,
    });
    expect(readActivityParams({ cat: "tool" })).toEqual({ ...BOARD, category: "tool" });
  });

  it("an unusable value is back at its default", () => {
    expect(
      readActivityParams({ view: "grid", cat: "nonsense", bot: "*", row: "", run: "x" }),
    ).toEqual(BOARD);
  });

  it("a row belongs to the wall and a run to the timeline", () => {
    expect(readActivityParams({ view: "timeline", row: "w1-0" }).row).toBeNull();
    expect(readActivityParams({ view: "board", row: "w1-0" }).row).toBeNull();
    expect(readActivityParams({ run: "r1" }).run).toBeNull();
  });
});

describe("writeActivityParams", () => {
  it("defaults are left out; any other key of the address is kept", () => {
    expect(writeActivityParams({ view: "wall", foo: "bar" }, BOARD)).toEqual({
      foo: "bar",
    });
  });

  it("writes what is not default, under its short name", () => {
    expect(
      writeActivityParams(
        {},
        { view: "timeline", category: "tool", bot: "writer", row: null, run: "r1" },
      ),
    ).toEqual({ view: "timeline", cat: "tool", bot: "writer", run: "r1" });
    expect(
      writeActivityParams({}, { view: "wall", category: "*", bot: "*", row: "w9-1", run: null }),
    ).toEqual({ view: "wall", row: "w9-1" });
    // The board is the default: its plain address says no view.
    expect(writeActivityParams({}, BOARD)).toEqual({});
  });

  it("a row is written only for the wall and a run only for the timeline", () => {
    expect(
      writeActivityParams(
        {},
        { view: "timeline", category: "*", bot: "*", row: "w1-0", run: null },
      ),
    ).toEqual({ view: "timeline" });
  });
});

describe("patchActivityParams", () => {
  it("switching views lets go of what the other view had picked", () => {
    const wall = { ...WALL, row: "w1-0" };
    expect(patchActivityParams(wall, { view: "timeline" })).toEqual({
      ...WALL,
      view: "timeline",
    });
    const timeline = { ...WALL, view: "timeline" as const, run: "r1" };
    expect(patchActivityParams(timeline, { view: "wall" })).toEqual(WALL);
    // The board picks nothing: a row or a run it is handed is let go.
    expect(patchActivityParams(wall, { view: "board" })).toEqual(BOARD);
  });

  it("a change that changes nothing says so", () => {
    expect(sameActivityParams(BOARD, patchActivityParams(BOARD, { bot: "*" }))).toBe(true);
    // A row the board cannot hold changes nothing there.
    expect(sameActivityParams(BOARD, patchActivityParams(BOARD, { row: "w1-0" }))).toBe(true);
    expect(sameActivityParams(WALL, patchActivityParams(WALL, { row: "w1-0" }))).toBe(false);
  });
});

describe("categoryLabelKey", () => {
  it("every wall category has its name", () => {
    expect(WALL_CATEGORIES.map(categoryLabelKey)).toEqual([
      "activity.catTool",
      "activity.catMessage",
      "activity.catSubtask",
      "activity.catApproval",
      "activity.catError",
    ]);
  });
});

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
// 2026-12-30 (operator, .goal/SPEC-needs-you-activity.md D1) the plain address is the diary on
// every screen size, and the board is one view among three; that decision supersedes the one of
// 2026-12-22, which made the board the default (动态 like a kanban). A link that names a row
// still lands on the wall, where a row belongs.

const DIARY = {
  view: "diary",
  category: "*",
  bot: "*",
  row: null,
  run: null,
  item: null,
  stamp: "*",
} as const;
const BOARD = {
  view: "board",
  category: "*",
  bot: "*",
  row: null,
  run: null,
  item: null,
  stamp: "*",
} as const;
const WALL = {
  view: "wall",
  category: "*",
  bot: "*",
  row: null,
  run: null,
  item: null,
  stamp: "*",
} as const;

describe("readActivityParams", () => {
  it("the plain address is the diary with everything in it (D1)", () => {
    expect(readActivityParams({})).toEqual(DIARY);
    expect(readActivityParams({ view: "diary" })).toEqual(DIARY);
    // The board keeps its own address.
    expect(readActivityParams({ view: "board" })).toEqual(BOARD);
  });

  it("reads the view, the category, the bot and what is picked", () => {
    expect(readActivityParams({ view: "timeline", cat: "tool", bot: "writer", run: "r1" })).toEqual(
      {
        view: "timeline",
        category: "tool",
        bot: "writer",
        row: null,
        run: "r1",
        item: null,
        stamp: "*",
      },
    );
    // A link that names a row is a link to the wall, whatever it says of the view.
    expect(readActivityParams({ cat: "error", bot: "main", row: "w5-0" })).toEqual({
      view: "wall",
      category: "error",
      bot: "main",
      row: "w5-0",
      run: null,
      item: null,
      stamp: "*",
    });
    // No view named is the diary (D1), with the kind kept for when the wall is opened.
    expect(readActivityParams({ cat: "tool" })).toEqual({ ...DIARY, category: "tool" });
  });

  it("an unusable value is back at its default", () => {
    expect(
      readActivityParams({ view: "grid", cat: "nonsense", bot: "*", row: "", run: "x" }),
    ).toEqual(DIARY);
  });

  it("a row belongs to the wall and a run to the timeline", () => {
    expect(readActivityParams({ view: "timeline", row: "w1-0" }).row).toBeNull();
    expect(readActivityParams({ view: "board", row: "w1-0" }).row).toBeNull();
    expect(readActivityParams({ view: "diary", row: "w1-0", run: "r1" })).toEqual(DIARY);
    expect(readActivityParams({ run: "r1" }).run).toBeNull();
    // A diary card belongs to the diary (D2).
    expect(readActivityParams({ view: "board", item: "h1" }).item).toBeNull();
    expect(readActivityParams({ item: "h1" })).toEqual({ ...DIARY, item: "h1" });
  });
});

describe("writeActivityParams", () => {
  it("defaults are left out; any other key of the address is kept", () => {
    expect(writeActivityParams({ view: "board", foo: "bar" }, DIARY)).toEqual({
      foo: "bar",
    });
    // The board is a view now: its address says so.
    expect(writeActivityParams({}, BOARD)).toEqual({ view: "board" });
  });

  it("writes what is not default, under its short name", () => {
    expect(
      writeActivityParams(
        {},
        {
          view: "timeline",
          category: "tool",
          bot: "writer",
          row: null,
          run: "r1",
          item: null,
          stamp: "*",
        },
      ),
    ).toEqual({ view: "timeline", cat: "tool", bot: "writer", run: "r1" });
    expect(writeActivityParams({}, { ...DIARY, item: "h1" })).toEqual({ item: "h1" });
    expect(
      writeActivityParams(
        {},
        { view: "wall", category: "*", bot: "*", row: "w9-1", run: null, item: null, stamp: "*" },
      ),
    ).toEqual({ view: "wall", row: "w9-1" });
    // The diary is the default: its plain address says no view.
    expect(writeActivityParams({}, DIARY)).toEqual({});
  });

  it("a row is written only for the wall and a run only for the timeline", () => {
    expect(
      writeActivityParams(
        {},
        {
          view: "timeline",
          category: "*",
          bot: "*",
          row: "w1-0",
          run: null,
          item: null,
          stamp: "*",
        },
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
    // The board and the diary pick nothing: a row or a run they are handed is let go.
    expect(patchActivityParams(wall, { view: "board" })).toEqual(BOARD);
    expect(patchActivityParams(timeline, { view: "diary" })).toEqual(DIARY);
    // A card the wall cannot hold is let go.
    expect(patchActivityParams({ ...DIARY, item: "h1" }, { view: "wall" })).toEqual(WALL);
    // The now line's pill is the diary's alone (D3).
    expect(readActivityParams({ view: "diary", stamp: "waiting" }).stamp).toBe("waiting");
    expect(readActivityParams({ view: "board", stamp: "waiting" }).stamp).toBe("*");
    expect(readActivityParams({ stamp: "nonsense" }).stamp).toBe("*");
    expect(writeActivityParams({}, { ...DIARY, stamp: "failed" })).toEqual({ stamp: "failed" });
    expect(patchActivityParams({ ...DIARY, stamp: "failed" }, { view: "wall" })).toEqual(WALL);
  });

  it("a change that changes nothing says so", () => {
    expect(sameActivityParams(BOARD, patchActivityParams(BOARD, { bot: "*" }))).toBe(true);
    expect(sameActivityParams(DIARY, patchActivityParams(DIARY, { row: "w1-0" }))).toBe(true);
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

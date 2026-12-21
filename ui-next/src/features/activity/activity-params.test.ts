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
// (spec §14.1, §14.3), so a link, a reload and the back button land on the same view.

const EVERYTHING = { view: "wall", category: "*", bot: "*", row: null, run: null } as const;

describe("readActivityParams", () => {
  it("the plain address is the event wall with everything in it", () => {
    expect(readActivityParams({})).toEqual(EVERYTHING);
  });

  it("reads the view, the category, the bot and what is picked", () => {
    expect(readActivityParams({ view: "timeline", cat: "tool", bot: "writer", run: "r1" })).toEqual(
      { view: "timeline", category: "tool", bot: "writer", row: null, run: "r1" },
    );
    expect(readActivityParams({ cat: "error", bot: "main", row: "w5-0" })).toEqual({
      view: "wall",
      category: "error",
      bot: "main",
      row: "w5-0",
      run: null,
    });
  });

  it("an unusable value is back at its default", () => {
    expect(
      readActivityParams({ view: "grid", cat: "nonsense", bot: "*", row: "", run: "x" }),
    ).toEqual(EVERYTHING);
  });

  it("a row belongs to the wall and a run to the timeline", () => {
    expect(readActivityParams({ view: "timeline", row: "w1-0" }).row).toBeNull();
    expect(readActivityParams({ run: "r1" }).run).toBeNull();
  });
});

describe("writeActivityParams", () => {
  it("defaults are left out; any other key of the address is kept", () => {
    expect(writeActivityParams({ view: "timeline", foo: "bar" }, EVERYTHING)).toEqual({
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
    ).toEqual({ row: "w9-1" });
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
    const wall = { ...EVERYTHING, row: "w1-0" };
    expect(patchActivityParams(wall, { view: "timeline" })).toEqual({
      ...EVERYTHING,
      view: "timeline",
    });
    const timeline = { ...EVERYTHING, view: "timeline" as const, run: "r1" };
    expect(patchActivityParams(timeline, { view: "wall" })).toEqual(EVERYTHING);
  });

  it("a change that changes nothing says so", () => {
    expect(sameActivityParams(EVERYTHING, patchActivityParams(EVERYTHING, { bot: "*" }))).toBe(
      true,
    );
    expect(sameActivityParams(EVERYTHING, patchActivityParams(EVERYTHING, { row: "w1-0" }))).toBe(
      false,
    );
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

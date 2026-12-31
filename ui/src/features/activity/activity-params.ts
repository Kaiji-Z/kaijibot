import type { WallCategory } from "./derive.ts";
import type { DiaryPill } from "./diary.ts";

// What the 动态 tab keeps in its address (spec §14.1, §14.3): the view, the category and the bot
// filter, and the one row or run the details column is about. Default values are left out, so
// the plain `/activity` is the diary (operator 2026-12-30, .goal/SPEC-needs-you-activity.md D1:
// the diary is the default on every screen size); the board — the default from 2026-12-22 until
// that decision — the event wall and the swim-lane timeline are the other three views.

export const WALL_CATEGORIES: readonly WallCategory[] = [
  "tool",
  "message",
  "subtask",
  "approval",
  "error",
];

export type ActivityView = "diary" | "board" | "wall" | "timeline";

function isView(value: string | undefined): value is ActivityView {
  return value === "diary" || value === "board" || value === "wall" || value === "timeline";
}

export type ActivityParams = {
  view: ActivityView;
  category: WallCategory | "*";
  bot: string | "*";
  /** A wall row the details column is about; only the wall has one. */
  row: string | null;
  /** A run of the timeline the details column is about; only the timeline has one. */
  run: string | null;
  /** A diary card the details column is about; only the diary has one (D2). */
  item: string | null;
  /** The now line's pill the diary is narrowed to (D3); "*" is every card. */
  stamp: DiaryPill | "*";
};

/** The keys this tab owns; any other key of the address is kept as it was. */
const KEYS: ReadonlySet<string> = new Set(["view", "cat", "bot", "row", "run", "item", "stamp"]);

function isPill(value: string | undefined): value is DiaryPill {
  return value === "running" || value === "waiting" || value === "failed" || value === "done";
}

function isCategory(value: string): value is WallCategory {
  return (WALL_CATEGORIES as readonly string[]).includes(value);
}

/** The params of the address, with anything unusable back at its default. A link that names a
 *  row but no view is a link from before the board: it lands on the wall, where a row belongs. */
export function readActivityParams(params: Record<string, string>): ActivityParams {
  const view: ActivityView = isView(params.view) ? params.view : params.row ? "wall" : "diary";
  const category = params.cat ?? "";
  return {
    view,
    category: isCategory(category) ? category : "*",
    bot: params.bot && params.bot !== "*" ? params.bot : "*",
    row: view === "wall" ? params.row || null : null,
    run: view === "timeline" ? params.run || null : null,
    item: view === "diary" ? params.item || null : null,
    stamp: view === "diary" && isPill(params.stamp) ? params.stamp : "*",
  };
}

/** The address's query for these params: defaults left out, any other key kept as it was. */
export function writeActivityParams(
  current: Record<string, string>,
  next: ActivityParams,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(current)) {
    if (!KEYS.has(key)) {
      out[key] = value;
    }
  }
  if (next.view !== "diary") {
    out.view = next.view;
  }
  if (next.category !== "*") {
    out.cat = next.category;
  }
  if (next.bot !== "*") {
    out.bot = next.bot;
  }
  if (next.view === "wall" && next.row) {
    out.row = next.row;
  }
  if (next.view === "timeline" && next.run) {
    out.run = next.run;
  }
  if (next.view === "diary" && next.item) {
    out.item = next.item;
  }
  if (next.view === "diary" && next.stamp !== "*") {
    out.stamp = next.stamp;
  }
  return out;
}

/** The next params after a change: a row belongs to the wall, a run to the timeline, a card and
 *  a pill to the diary, so switching views lets the others go. */
export function patchActivityParams(
  current: ActivityParams,
  patch: Partial<ActivityParams>,
): ActivityParams {
  const next: ActivityParams = { ...current, ...patch };
  next.row = next.view === "wall" ? next.row : null;
  next.run = next.view === "timeline" ? next.run : null;
  next.item = next.view === "diary" ? next.item : null;
  next.stamp = next.view === "diary" ? next.stamp : "*";
  return next;
}

/** The i18n key of a category's name: `tool` → `activity.catTool`. */
export function categoryLabelKey(category: WallCategory): string {
  return `activity.cat${category.charAt(0).toUpperCase()}${category.slice(1)}`;
}

/** Whether two param sets say the same thing (a change that changes nothing writes no address). */
export function sameActivityParams(a: ActivityParams, b: ActivityParams): boolean {
  return (
    a.view === b.view &&
    a.category === b.category &&
    a.bot === b.bot &&
    a.row === b.row &&
    a.run === b.run &&
    a.item === b.item &&
    a.stamp === b.stamp
  );
}

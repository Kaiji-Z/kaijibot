import type { WallCategory } from "./derive.ts";

// What the 动态 tab keeps in its address (spec §14.1, §14.3): the view, the category and the bot
// filter, and the one row or run the details column is about. Default values are left out, so the
// plain `/activity` is the event wall with everything in it.

export const WALL_CATEGORIES: readonly WallCategory[] = [
  "tool",
  "message",
  "subtask",
  "approval",
  "error",
];

export type ActivityView = "wall" | "timeline";

export type ActivityParams = {
  view: ActivityView;
  category: WallCategory | "*";
  bot: string | "*";
  /** A wall row the details column is about; only the wall has one. */
  row: string | null;
  /** A run of the timeline the details column is about; only the timeline has one. */
  run: string | null;
};

/** The keys this tab owns; any other key of the address is kept as it was. */
const KEYS: ReadonlySet<string> = new Set(["view", "cat", "bot", "row", "run"]);

function isCategory(value: string): value is WallCategory {
  return (WALL_CATEGORIES as readonly string[]).includes(value);
}

/** The params of the address, with anything unusable back at its default. */
export function readActivityParams(params: Record<string, string>): ActivityParams {
  const view: ActivityView = params.view === "timeline" ? "timeline" : "wall";
  const category = params.cat ?? "";
  return {
    view,
    category: isCategory(category) ? category : "*",
    bot: params.bot && params.bot !== "*" ? params.bot : "*",
    row: view === "wall" ? params.row || null : null,
    run: view === "timeline" ? params.run || null : null,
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
  if (next.view !== "wall") {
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
  return out;
}

/** The next params after a change: a row belongs to the wall and a run to the timeline, so
 *  switching views lets the other one go. */
export function patchActivityParams(
  current: ActivityParams,
  patch: Partial<ActivityParams>,
): ActivityParams {
  const next: ActivityParams = { ...current, ...patch };
  next.row = next.view === "wall" ? next.row : null;
  next.run = next.view === "timeline" ? next.run : null;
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
    a.run === b.run
  );
}

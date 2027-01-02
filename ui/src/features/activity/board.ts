import { sessionBusy, WAITING_KINDS } from "../../domain/bot-status.ts";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import { sessionTitleOf } from "../../domain/session-list.ts";
import type { AttentionItem, RunView, SessionRow } from "../../domain/types.ts";
import { mainSessionKeyFor, type UiUser } from "../../domain/ui-user.ts";
import { ACTIVITY_WINDOW_MS } from "../../state/activityBuffer.ts";
import type { LaneRun, WallRow } from "./derive.ts";

// The 动态 page's board (operator 2026-12-22: 动态 should read like a kanban — everything at a
// glance). One card per conversation that did something in the wall's day, in the column of
// where it stands: in progress, waiting for the user, failed, or done. Pure — the page renders
// what this returns.

export type BoardColumn = "running" | "waiting" | "error" | "done";

/** What a waiting card waits for: the attention items that need the user's own decision. */
export type WaitingKind = "approval.exec" | "approval.plugin" | "question";

export const BOARD_COLUMNS: readonly BoardColumn[] = ["running", "waiting", "error", "done"];

/** The i18n key of a column's name. */
export const BOARD_COLUMN_KEY: Record<BoardColumn, string> = {
  running: "activity.colRunning",
  waiting: "activity.colWaiting",
  error: "activity.colError",
  done: "activity.colDone",
};

export type BoardCard = {
  /** The session's key: the card opens that conversation. */
  key: string;
  botId: string | null;
  title: string;
  column: BoardColumn;
  updatedAt: number;
  /** What it did last, as the wall's newest row of this session says. */
  verbKey: string | null;
  object: string;
  /** A turn the user stopped: done, but not finished on its own. */
  stopped: boolean;
  /** A spawned child's conversation (drawn with the subtask mark). */
  subtask: boolean;
  /** What a waiting card waits for (the kind of its open attention item). */
  waitingKind: WaitingKind | null;
};

/**
 * The board's cards. Where a conversation stands:
 *  - running: it is in fact busy (the same verdict as the bot list — a row left `running` by a
 *    stop is not believed);
 *  - waiting: something in the inbox waits for the user on it (the item names the session, else
 *    the bot's running conversation, else the bot's own) — whatever else it is doing;
 *  - error: its last run failed, or an open run error names it;
 *  - done: everything else that did something in the wall's day.
 * A conversation with nothing to show (opened, never used) has no card; a room member's
 * conversation belongs to its room.
 */
export function boardCardsOf(args: {
  rows: Record<string, SessionRow>;
  /** The buffer's runs: what the connection brought and what the transcripts gave back. */
  runs: readonly LaneRun[];
  /** The page's own folded runs (what decides whether a row that says running is believed). */
  runViews: Readonly<Record<string, RunView>>;
  wall: readonly WallRow[];
  attention: readonly AttentionItem[];
  roomSessionKeys: ReadonlySet<string>;
  untitledTitle: string;
  now: number;
  /** The current Control UI user (U3): a visit to the bot lands on its own conversation. */
  user?: UiUser | null;
}): BoardCard[] {
  const runsOf = new Map<string, LaneRun[]>();
  for (const run of args.runs) {
    const list = runsOf.get(run.sessionKey) ?? [];
    list.push(run);
    runsOf.set(run.sessionKey, list);
  }
  const viewsOf = new Map<string, RunView[]>();
  for (const run of Object.values(args.runViews)) {
    const list = viewsOf.get(run.sessionKey) ?? [];
    list.push(run);
    viewsOf.set(run.sessionKey, list);
  }
  const lastWallOf = new Map<string, WallRow>();
  for (const row of args.wall) {
    lastWallOf.set(row.sessionKey, row);
  }

  const cards: BoardCard[] = [];
  for (const row of Object.values(args.rows)) {
    const key = row.key;
    if (args.roomSessionKeys.has(key)) {
      continue;
    }
    const runs = runsOf.get(key) ?? [];
    const lastRun = runs.at(-1);
    const lastWall = lastWallOf.get(key);
    const mine = viewsOf.get(key) ?? [];
    // The page's own verdict (the bot list's); one correction from the buffer — a run the page
    // still holds open is over once the buffer saw it end, and nothing newer is in flight there.
    const openInBuffer = runs.some((run) => run.state === "running");
    const newestEnd = Math.max(
      0,
      ...runs.filter((run) => run.state !== "running").map((run) => run.endMs ?? 0),
    );
    const endedSince = newestEnd >= (row.startedAt ?? 0);
    const running =
      sessionBusy(row, mine, args.now) && !(runs.length > 0 && !openInBuffer && endedSince);
    // What the page did not see (a channel's conversation, a turn before the backfill) still
    // counts while the row says it was touched in the wall's day.
    const touched =
      typeof row.updatedAt === "number" && row.updatedAt >= args.now - ACTIVITY_WINDOW_MS;
    const used = Boolean(row.lastMessagePreview) || (row.totalTokens ?? 0) > 0;
    if (!(running || runs.length > 0 || lastWall !== undefined || (touched && used))) {
      continue;
    }
    const subtask = key.includes(":subagent:");
    cards.push({
      key,
      botId: botIdOfSessionKey(key),
      title: subtask && row.displayName ? row.displayName : sessionTitleOf(row, args.untitledTitle),
      column: running ? "running" : lastRun?.state === "failed" ? "error" : "done",
      updatedAt:
        typeof row.updatedAt === "number"
          ? row.updatedAt
          : (lastRun?.endMs ?? lastRun?.startMs ?? args.now),
      verbKey: lastWall?.verbKey ?? null,
      object: lastWall?.object ?? "",
      stopped:
        !running &&
        (lastRun?.state === "aborted" ||
          mine.some((run) => run.state === "aborted") ||
          row.abortedLastRun === true),
      subtask,
      waitingKind: null,
    });
  }

  // What the inbox has open goes to the conversation it is about: a question or an approval
  // waits for the user; a run error belongs with the failures.
  const byKey = new Map(cards.map((card) => [card.key, card]));
  const byBot = new Map<string, BoardCard[]>();
  for (const card of cards) {
    if (card.botId) {
      const list = byBot.get(card.botId) ?? [];
      list.push(card);
      byBot.set(card.botId, list);
    }
  }
  for (const item of args.attention) {
    if (item.status !== "open") {
      continue;
    }
    const own = item.sessionKey ? byKey.get(item.sessionKey) : undefined;
    const botCards = (item.agentId ? byBot.get(item.agentId) : undefined) ?? [];
    const freshest = botCards.toSorted((a, b) => b.updatedAt - a.updatedAt);
    const target =
      own ??
      freshest.find((card) => card.column === "running") ??
      homeCardOf(freshest, item.agentId, args.user);
    // Waiting outranks working, as in the bot list: a run may well be in flight behind an
    // approval it cannot pass. A failure only claims a conversation that is not busy again.
    if (!target || (item.kind !== "run.error" && !isWaiting(item.kind))) {
      continue;
    }
    if (isWaiting(item.kind)) {
      target.column = "waiting";
      target.waitingKind ??= item.kind;
    } else if (target.column === "done") {
      target.column = "error";
    }
  }
  return cards;
}

/** Where a visit to the bot lands: its own conversation, else the one touched last. */
function homeCardOf(
  cards: BoardCard[],
  botId: string | undefined,
  user?: UiUser | null,
): BoardCard | undefined {
  const main = botId
    ? cards.find((card) => card.key === mainSessionKeyFor(botId, user))
    : undefined;
  return main ?? cards[0];
}

function isWaiting(kind: AttentionItem["kind"]): kind is WaitingKind {
  return WAITING_KINDS.has(kind);
}

/** How many cards a column shows before it says how many more it holds. */
export const COLUMN_CARDS = 30;

/** The cards of one column, freshest first, cut to `limit`. */
export function columnCards(
  cards: readonly BoardCard[],
  column: BoardColumn,
  limit = COLUMN_CARDS,
): BoardCard[] {
  return cards
    .filter((card) => card.column === column)
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

/** The count of a column, whatever the cut. */
export function columnCount(cards: readonly BoardCard[], column: BoardColumn): number {
  return cards.filter((card) => card.column === column).length;
}

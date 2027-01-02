import { runningRowBelieved } from "./bot-status.ts";
import { plainMarks } from "./lead-line.ts";
import { ENVELOPE_MARK_RE, stripPreview } from "./timeline.ts";
import type { SessionRow } from "./types.ts";
import { mainSessionKeyFor, type UiUser } from "./ui-user.ts";

// The sessions a bot's page lists in its info rail (operator 2026-12-22: a bot is the center of
// the console with one continuous conversation, but the gateway holds sessions under it — the
// rail picks one, opens a new one, renames or deletes one).

export type SessionListEntry = {
  key: string;
  /** What the row is called: the name the user gave, else the gateway's derived title, else the
   *  first line of the last message, else the fallback for its kind. */
  title: string;
  /** The bot's own conversation (`agent:<id>:main`). */
  main: boolean;
  updatedAt: number;
  /** The gateway's row says a run is in flight, and the row is young enough for that to be so. */
  running: boolean;
  /** The user keeps this conversation on top (chat-parity C4); absent when they do not. */
  pinned?: boolean;
  /** What was said last in it, as plain words — what the list finds a session by besides its
   *  name (chat-parity C4); absent when nothing was. */
  lastMessage?: string;
};

/** The day a conversation was last held in, for the list's headings (chat-parity C4). */
export type SessionBucket = "pinned" | "today" | "yesterday" | "earlier";

export type SessionGroup = {
  bucket: SessionBucket;
  entries: SessionListEntry[];
};

/** The bot's own conversation for the current user (U3): `agent:<bot>:ui:<id>` for a named
 *  Control UI user, `agent:<bot>:main` for the legacy operator and when multi-user is off. */
export function sessionMainKey(botId: string, user?: UiUser | null): string {
  return mainSessionKeyFor(botId, user);
}

/** Where a user-opened session's key starts; a room member's looks the same, so those are
 *  excluded by key (live 2026-12-22: `sessions.create` without a key gives this shape). */
function dashboardPrefix(botId: string): string {
  return `agent:${botId}:dashboard:`;
}

/** The first line of a message preview as plain words, cut to a title's length. A preview is a
 *  message as written (markdown and all: "**结论：9.9 更大。**" was a bot's line seen live),
 *  so the marks a title cannot carry come off. The gateway writes the preview of a message it
 *  wrapped for the agent with that wrapper in front (a board card read 「Sender (untrusted
 *  metadata):」, live 2026-12-22): the words alone are the title. The per-turn context a user's
 *  stored turn carries behind that wrapper comes off with it. */
function previewTitle(preview: string | undefined): string | undefined {
  const first = stripPreview(preview ?? "")
    .split("\n")
    .find((part) => part.trim() !== "");
  // A preview the wrapper fills whole (the message beyond it was cut off) names nothing.
  if (first === undefined || ENVELOPE_MARK_RE.test(first)) {
    return undefined;
  }
  const line = plainMarks(first);
  if (!line) {
    return undefined;
  }
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}

/** The last message whole, as the words that were said: marks off, the gateway's wrapper off,
 *  line breaks as spaces — the list is searched in it (chat-parity C4). */
function lastMessageWords(preview: string | undefined): string | undefined {
  if (!preview) {
    return undefined;
  }
  const words = plainMarks(stripPreview(preview)).replace(/\s+/g, " ").trim();
  return words || undefined;
}

/** What a session other than the bot's own is called. A named session keeps its name; one the
 *  gateway titled after the conversation shows that; an unnamed one its last message's first
 *  line; a fresh one its fallback. */
export function sessionTitleOf(
  row: Pick<SessionRow, "label" | "derivedTitle" | "lastMessagePreview">,
  fallback: string,
): string {
  return (
    row.label?.trim() ||
    row.derivedTitle?.trim() ||
    previewTitle(row.lastMessagePreview) ||
    fallback
  );
}

/**
 * The sessions of `botId` the rail lists, its own conversation first and the rest freshest
 * first. Room members (`roomSessionKeys`), spawned children (a row with a parent) and every
 * other system key (heartbeat, cron) are not the user's to pick, so they stay out.
 */
export function listableSessions(args: {
  rows: Record<string, SessionRow>;
  botId: string;
  roomSessionKeys: ReadonlySet<string>;
  /** The fallback names: the main conversation's and an untitled one's. */
  mainTitle: string;
  untitledTitle: string;
  /** The current Control UI user (U3): its own conversation is the list's main one. */
  user?: UiUser | null;
  /** The clock the rows' `running` is believed against (domain/bot-status.ts). */
  now: number;
}): SessionListEntry[] {
  const main = sessionMainKey(args.botId, args.user);
  const prefix = dashboardPrefix(args.botId);
  const out: SessionListEntry[] = [];
  for (const row of Object.values(args.rows)) {
    // The bot's own conversation is always listed, row or no row (a bot never talked to has
    // none), so it is put in below rather than taken from the rows.
    if (row.key === main || !row.key.startsWith(prefix)) {
      continue;
    }
    if (args.roomSessionKeys.has(row.key) || row.parentSessionKey || row.spawnedBy) {
      continue;
    }
    const words = lastMessageWords(row.lastMessagePreview);
    out.push({
      key: row.key,
      title: sessionTitleOf(row, args.untitledTitle),
      main: false,
      updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
      running: runningRowBelieved(row, args.now),
      ...(row.pinned ? { pinned: true } : {}),
      ...(words ? { lastMessage: words } : {}),
    });
  }
  const mainRow = args.rows[main];
  const mainWords = lastMessageWords(mainRow?.lastMessagePreview);
  out.push({
    key: main,
    // The bot's own conversation is the bot's own conversation: its name when the user gave
    // one, else the fixed title — not a line of whatever was said last.
    title: mainRow?.label?.trim() || args.mainTitle,
    main: true,
    updatedAt: typeof mainRow?.updatedAt === "number" ? mainRow.updatedAt : 0,
    running: runningRowBelieved(mainRow, args.now),
    // The own conversation is always first: it has no pin of its own.
    ...(mainWords ? { lastMessage: mainWords } : {}),
  });
  // `toSorted` keeps the input order among equals. Pinned conversations go first, whatever
  // their age (that is what a pin is for, chat-parity C4); then the bot's own conversation,
  // where a new visit lands; then the rest freshest first.
  return out.toSorted((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    if (a.main !== b.main) {
      return a.main ? -1 : 1;
    }
    return b.updatedAt - a.updatedAt;
  });
}

/**
 * The sessions whose name or last message says `query` (chat-parity C4), in the list's order.
 * Either way the case falls, and what the box has around the words is not looked for; a blank
 * box asks for them all.
 */
export function searchSessions(list: SessionListEntry[], query: string): SessionListEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return list;
  }
  return list.filter(
    (entry) =>
      entry.title.toLowerCase().includes(needle) ||
      (entry.lastMessage?.toLowerCase().includes(needle) ?? false),
  );
}

/**
 * The list under its headings (chat-parity C4): pinned conversations on top, then the rest by
 * the day they were last held in — today, yesterday, earlier — each in the list's order. An
 * empty group is left out. A conversation never held (a bot not yet talked to) counts as
 * today's: it is the one a new visit opens.
 */
export function groupSessions(list: SessionListEntry[], now: number): SessionGroup[] {
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const today = startOfDay.getTime();
  const yesterday = today - 86_400_000;
  const groups = new Map<SessionBucket, SessionListEntry[]>();
  for (const entry of list) {
    const bucket: SessionBucket = entry.pinned
      ? "pinned"
      : entry.updatedAt <= 0 || entry.updatedAt >= today
        ? "today"
        : entry.updatedAt >= yesterday
          ? "yesterday"
          : "earlier";
    const bucketList = groups.get(bucket) ?? [];
    bucketList.push(entry);
    groups.set(bucket, bucketList);
  }
  return (["pinned", "today", "yesterday", "earlier"] as const)
    .filter((bucket) => groups.has(bucket))
    .map((bucket) => ({ bucket, entries: groups.get(bucket) ?? [] }));
}

/** The current session keys of every room, as `coordination.get` holds them. */
export function roomSessionKeysOf(
  rooms: ReadonlyArray<{ sessionKeys?: Record<string, string> }>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const room of rooms) {
    for (const key of Object.values(room.sessionKeys ?? {})) {
      if (key) {
        keys.add(key);
      }
    }
  }
  return keys;
}

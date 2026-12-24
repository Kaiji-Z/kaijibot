import { plainMarks } from "./lead-line.ts";
import { ENVELOPE_MARK_RE, stripPreview } from "./timeline.ts";
import type { SessionRow } from "./types.ts";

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
  /** The gateway's row says a run is in flight. */
  running: boolean;
};

export function sessionMainKey(botId: string): string {
  return `agent:${botId}:main`;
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
}): SessionListEntry[] {
  const main = sessionMainKey(args.botId);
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
    out.push({
      key: row.key,
      title: sessionTitleOf(row, args.untitledTitle),
      main: false,
      updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
      running: row.status === "running",
    });
  }
  const mainRow = args.rows[main];
  out.push({
    key: main,
    // The bot's own conversation is the bot's own conversation: its name when the user gave
    // one, else the fixed title — not a line of whatever was said last.
    title: mainRow?.label?.trim() || args.mainTitle,
    main: true,
    updatedAt: typeof mainRow?.updatedAt === "number" ? mainRow.updatedAt : 0,
    running: mainRow?.status === "running",
  });
  // `toSorted` keeps the input order among equals; the main conversation goes first whatever its
  // age (a bot's own line is where a new visit lands).
  return out.toSorted((a, b) => {
    if (a.main !== b.main) {
      return a.main ? -1 : 1;
    }
    return b.updatedAt - a.updatedAt;
  });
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

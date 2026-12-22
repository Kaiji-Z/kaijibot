import { describe, expect, it } from "vitest";
import type { AttentionItem, RunView, SessionRow } from "../../domain/types.ts";
import { createBotsStore } from "../../state/botsStore.ts";
import {
  boardCardsOf,
  columnCards,
  columnCount,
  type BoardCard,
  type BoardColumn,
} from "./board.ts";
import { laneRunsOf, wallRowsOf } from "./derive.ts";

// The board of the 动态 page (operator 2026-12-22: 动态 like a kanban): one card per
// conversation that did something in the wall's day, in the column of where it stands.

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const T0 = NOW - 60_000;

const MAIN = "agent:main:main";
const WRITER = "agent:writer:main";
const CHILD = "agent:main:subagent:abc";

type Entry = Parameters<typeof laneRunsOf>[0][number];
type Frame = Entry["frame"];

const frame = (event: string, payload: Record<string, unknown>): Frame =>
  ({ type: "event", event, payload }) as Frame;

function row(key: string, over: Partial<SessionRow> = {}): SessionRow {
  return { key, kind: "direct", updatedAt: T0, sessionId: `s-${key}`, ...over };
}

/** A run of the buffer: one start edge and its end (none while it is open). */
function run(
  sessionKey: string,
  runId: string,
  end: "end" | "error" | "abort" | null,
  start = T0,
): Entry[] {
  const entries: Entry[] = [
    {
      receivedAt: start,
      frame: frame("agent", {
        runId,
        stream: "lifecycle",
        sessionKey,
        ts: start,
        data: { phase: "start", startedAt: start },
      }),
    },
  ];
  if (end) {
    entries.push({
      receivedAt: start + 1000,
      frame: frame("agent", {
        runId,
        stream: "lifecycle",
        sessionKey,
        ts: start + 1000,
        data: { phase: end },
      }),
    });
  }
  return entries;
}

/** The board over the given rows and buffer frames, folded the way the page folds them. */
function cards(
  args: {
    rows?: Record<string, SessionRow>;
    entries?: readonly Entry[];
    runViews?: Record<string, RunView>;
    attention?: AttentionItem[];
    roomSessionKeys?: Set<string>;
  } = {},
) {
  const entries = args.entries ?? [];
  return boardCardsOf({
    rows: args.rows ?? {},
    runs: laneRunsOf(entries, NOW),
    runViews: args.runViews ?? {},
    wall: wallRowsOf(entries),
    attention: args.attention ?? [],
    roomSessionKeys: args.roomSessionKeys ?? new Set(),
    untitledTitle: "New conversation",
    now: NOW,
  });
}

const columnsOf = (list: BoardCard[]) =>
  Object.fromEntries(list.map((card) => [card.key, card.column])) as Record<string, BoardColumn>;

describe("boardCardsOf — where a conversation stands", () => {
  it("a finished run is done, a failed one is an error, an open one is in progress", () => {
    const X = "agent:main:dashboard:x";
    const list = cards({
      // The row of a run in flight says so, as the gateway keeps it.
      rows: { [MAIN]: row(MAIN), [WRITER]: row(WRITER), [X]: row(X, { status: "running" }) },
      entries: [...run(MAIN, "r1", "end"), ...run(WRITER, "r2", "error"), ...run(X, "r3", null)],
    });
    expect(columnsOf(list)).toEqual({ [MAIN]: "done", [WRITER]: "error", [X]: "running" });
    expect(list.find((card) => card.key === MAIN)?.botId).toBe("main");
    expect(list.find((card) => card.key === WRITER)?.stopped).toBe(false);
  });

  it("a stopped turn is done and marked stopped; a row that remembers one says the same", () => {
    const stopped = cards({ rows: { [MAIN]: row(MAIN) }, entries: run(MAIN, "r1", "abort") });
    expect(stopped[0]!.column).toBe("done");
    expect(stopped[0]!.stopped).toBe(true);
    // After a reload the buffer is empty; the row still remembers.
    const remembered = cards({
      rows: { [MAIN]: row(MAIN, { abortedLastRun: true, totalTokens: 40 }) },
    });
    expect(remembered[0]!.stopped).toBe(true);
  });

  it("a row left running by a stop is not believed: what the page saw ends it", () => {
    // 2026-12-22 (evidence R37): `chat.abort` answered, an `aborted` row landed, no lifecycle
    // end followed and the session store kept saying `running`. The runs the page folded from
    // the same frames say the turn is over; the board believes those, not the row.
    const frames: Entry[] = [
      ...run(MAIN, "r1", null, T0 - 5000),
      {
        receivedAt: T0,
        frame: frame("chat", {
          runId: "r1",
          sessionKey: MAIN,
          state: "aborted",
          ts: T0,
          message: {
            role: "assistant",
            content: [{ type: "text", text: "写了一半" }],
            timestamp: T0 - 1000,
            durationMs: 1000,
          },
        }),
      },
    ];
    const bots = createBotsStore();
    bots
      .getState()
      .sessionSnapshot([row(MAIN, { status: "running", startedAt: T0 - 5000, totalTokens: 1 })]);
    for (const entry of frames) {
      bots.getState().ingest(entry.frame);
    }
    const runningRow = row(MAIN, { status: "running", startedAt: T0 - 5000, totalTokens: 1 });
    const list = cards({
      rows: { [MAIN]: runningRow },
      entries: frames,
      runViews: bots.getState().runs,
    });
    expect(columnsOf(list)).toEqual({ [MAIN]: "done" });
    expect(list[0]!.stopped).toBe(true);
    // Without what the page saw the row is taken at its word.
    expect(columnsOf(cards({ rows: { [MAIN]: runningRow } }))).toEqual({ [MAIN]: "running" });
  });

  it("a run the page still holds open is over once the buffer saw it end; a newer one is in progress", () => {
    const open: RunView = {
      runId: "r1",
      sessionKey: MAIN,
      startedAt: T0 - 5000,
      state: "running",
      steps: [],
      children: [],
    };
    const rows = { [MAIN]: row(MAIN, { status: "running", startedAt: T0 - 5000, totalTokens: 1 }) };
    // The buffer saw r1 end after the row's run began: that run is over.
    expect(
      columnsOf(
        cards({ rows, entries: run(MAIN, "r1", "end", T0 - 5000), runViews: { r1: open } }),
      ),
    ).toEqual({
      [MAIN]: "done",
    });
    // The row reports a run that began after what the buffer saw end: that one is in flight.
    const newer = { [MAIN]: row(MAIN, { status: "running", startedAt: T0 + 100, totalTokens: 1 }) };
    expect(
      columnsOf(
        cards({ rows: newer, entries: run(MAIN, "r0", "end", T0 - 9000), runViews: { r1: open } }),
      ),
    ).toEqual({ [MAIN]: "running" });
  });

  it("a conversation nothing is known of but that was used today still has a card; one idle for long has none", () => {
    const FRESH = "agent:writer:dashboard:new";
    const list = cards({
      rows: {
        // Used from a channel: no frame of it ever reached this page.
        [WRITER]: row(WRITER, {
          updatedAt: NOW - 3_600_000,
          totalTokens: 900,
          lastMessagePreview: "好的",
        }),
        [MAIN]: row(MAIN, {
          updatedAt: NOW - 3 * DAY,
          totalTokens: 900,
          lastMessagePreview: "旧的",
        }),
        [FRESH]: row(FRESH, { updatedAt: NOW - 1000 }),
      },
    });
    expect(list.map((card) => card.key)).toEqual([WRITER]);
    expect(list[0]).toMatchObject({ column: "done", title: "好的", verbKey: null, object: "" });
  });

  it("a room member's conversation belongs to its room", () => {
    const ROOM = "agent:main:room:study";
    expect(
      cards({ rows: { [ROOM]: row(ROOM, { totalTokens: 5 }) }, roomSessionKeys: new Set([ROOM]) }),
    ).toEqual([]);
  });

  it("the card says what it did last, as the wall's newest row of it says", () => {
    const entries = run(MAIN, "r1", "end");
    entries.splice(1, 0, {
      receivedAt: T0 + 500,
      frame: frame("agent", {
        runId: "r1",
        stream: "tool",
        sessionKey: MAIN,
        ts: T0 + 500,
        data: { phase: "start", name: "read", toolCallId: "c1", args: { path: "README.md" } },
      }),
    });
    const list = cards({ rows: { [MAIN]: row(MAIN, { label: "周报" }) }, entries });
    expect(list[0]).toMatchObject({
      title: "周报",
      verbKey: "activity.verbRead",
      object: "README.md",
      updatedAt: T0,
    });
  });

  it("a spawned child is marked a subtask and named by what it was asked to do", () => {
    const list = cards({
      rows: { [CHILD]: row(CHILD, { displayName: "查资料", totalTokens: 1 }) },
    });
    expect(list[0]).toMatchObject({ key: CHILD, botId: "main", subtask: true, title: "查资料" });
  });
});

describe("boardCardsOf — what the inbox has open", () => {
  const open = (kind: AttentionItem["kind"], over: Partial<AttentionItem> = {}): AttentionItem => ({
    id: `it:${kind}`,
    kind,
    status: "open",
    createdAt: T0,
    updatedAt: T0,
    detail: {},
    ...over,
  });

  it("an open question moves its conversation to 「等你」 and says what it waits for", () => {
    const list = cards({
      rows: { [MAIN]: row(MAIN, { label: "主线", totalTokens: 1 }), [WRITER]: row(WRITER) },
      entries: run(WRITER, "r2", "end"),
      attention: [open("question", { sessionKey: WRITER })],
    });
    expect(list.find((card) => card.key === WRITER)).toMatchObject({
      column: "waiting",
      waitingKind: "question",
    });
    expect(columnsOf(list)[MAIN]).toBe("done");
  });

  it("waiting outranks in progress: a run in flight behind an approval still waits", () => {
    const list = cards({
      rows: { [MAIN]: row(MAIN, { status: "running" }) },
      attention: [open("approval.exec", { agentId: "main" })],
    });
    expect(list[0]).toMatchObject({ column: "waiting", waitingKind: "approval.exec" });
  });

  it("an item that names no conversation goes to the bot's own, else the one touched last", () => {
    const A = "agent:writer:dashboard:a";
    const B = "agent:writer:dashboard:b";
    const list = cards({
      rows: {
        [A]: row(A, { updatedAt: T0 - 10, totalTokens: 1 }),
        [B]: row(B, { updatedAt: T0, totalTokens: 1 }),
      },
      attention: [open("question", { agentId: "writer" })],
    });
    expect(columnsOf(list)).toEqual({ [A]: "done", [B]: "waiting" });
  });

  it("an open run error claims a finished conversation, not one busy again", () => {
    const finished = cards({
      rows: { [MAIN]: row(MAIN, { totalTokens: 1 }) },
      attention: [open("run.error", { sessionKey: MAIN })],
    });
    expect(finished[0]!.column).toBe("error");
    const busyAgain = cards({
      rows: { [MAIN]: row(MAIN, { status: "running" }) },
      attention: [open("run.error", { sessionKey: MAIN })],
    });
    expect(busyAgain[0]!.column).toBe("running");
  });

  it("a decided item moves nothing", () => {
    const list = cards({
      rows: { [MAIN]: row(MAIN, { totalTokens: 1 }) },
      attention: [open("question", { sessionKey: MAIN, status: "resolved" })],
    });
    expect(list[0]!.column).toBe("done");
  });
});

describe("the columns", () => {
  const card = (key: string, column: BoardColumn, updatedAt: number): BoardCard => ({
    key,
    botId: null,
    title: key,
    column,
    updatedAt,
    verbKey: null,
    object: "",
    stopped: false,
    subtask: false,
    waitingKind: null,
  });

  it("the cards of a column come freshest first and are cut; the count is whole", () => {
    const list = [
      card("a", "done", 1),
      card("b", "done", 3),
      card("c", "done", 2),
      card("d", "running", 9),
    ];
    expect(columnCards(list, "done").map((entry) => entry.key)).toEqual(["b", "c", "a"]);
    expect(columnCards(list, "done", 2).map((entry) => entry.key)).toEqual(["b", "c"]);
    expect(columnCount(list, "done")).toBe(3);
    expect(columnCount(list, "waiting")).toBe(0);
  });
});

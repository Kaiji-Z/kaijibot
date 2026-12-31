import { describe, expect, it, vi } from "vitest";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { GatewayRequest } from "../../rpc/agents.ts";
import type { ChatMessageRow } from "../../rpc/chat.ts";
import { createActivityBuffer } from "../../state/activityBuffer.ts";
import { createBotsStore } from "../../state/botsStore.ts";
import { backfillActivity, backfillSessionsOf, historyEntriesOf } from "./backfill.ts";

// The history before the connection (operator 2026-12-22: 动态 must show what happened before the
// page connected): the recent conversations' transcripts are rebuilt into the frames the wall and
// the timeline read, cut at the connection.

const KEY = "agent:main:main";
const CUTOFF = 1_800_000_000_000;
const T0 = CUTOFF - 600_000;

const user = (text: string, at: number): ChatMessageRow => ({
  role: "user",
  content: text,
  timestamp: at,
});

const call = (at: number, over: Partial<ChatMessageRow> = {}): ChatMessageRow => ({
  role: "assistant",
  content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "README.md" } }],
  stopReason: "toolUse",
  timestamp: at,
  durationMs: 1000,
  ...over,
});

const result = (at: number, over: Partial<ChatMessageRow> = {}): ChatMessageRow => ({
  role: "toolResult",
  toolCallId: "c1",
  toolName: "read",
  isError: false,
  timestamp: at,
  ...over,
});

const reply = (at: number, text: string, over: Partial<ChatMessageRow> = {}): ChatMessageRow => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason: "stop",
  timestamp: at,
  durationMs: 2000,
  ...over,
});

/** One line per frame: what it is and when it sits. */
const outline = (frames: readonly GatewayFrame[]): string[] =>
  frames.map((frame) => {
    const event = frame.type === "event" ? frame.event : frame.type;
    const payload = (frame as { payload?: Record<string, unknown> }).payload ?? {};
    const phase =
      payload.phase ?? payload.state ?? (payload.data as { phase?: string } | undefined)?.phase;
    return `${event}:${String(phase)}`;
  });

describe("historyEntriesOf", () => {
  it("a turn is rebuilt as its edges: the start, the tool calls and their results, the reply, the end", () => {
    const entries = historyEntriesOf(
      KEY,
      [user("读一下 README", T0), call(T0 + 10), result(T0 + 1010), reply(T0 + 2000, "读完了")],
      CUTOFF,
    );
    expect(outline(entries.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "agent:start",
      "agent:result",
      "chat:final",
      "sessions.changed:end",
    ]);
    // The times are the transcript's: a call's result sits where the call ended.
    expect(entries.map((entry) => entry.receivedAt)).toEqual([
      T0,
      T0 + 10,
      T0 + 1010,
      T0 + 4000,
      T0 + 4000,
    ]);
    const [start, tool, done, final, end] = entries.map((entry) => entry.frame) as Array<{
      payload: Record<string, unknown>;
    }>;
    // The run's id is its session and the moment the turn began (D4, 2026-12-31): a stable key,
    // so a turn read again after a reconnect is the same run. It used to be the turn's ordinal in
    // the tail (hist:…:0), which every new turn shifted.
    expect(start.payload).toMatchObject({
      sessionKey: KEY,
      phase: "start",
      runId: `hist:${KEY}:${T0}`,
    });
    expect(tool.payload).toMatchObject({
      stream: "tool",
      runId: `hist:${KEY}:${T0}`,
      data: { phase: "start", name: "read", toolCallId: "c1", args: { path: "README.md" } },
    });
    expect(done.payload).toMatchObject({
      data: { phase: "result", toolCallId: "c1", isError: false },
    });
    expect(final.payload).toMatchObject({ state: "final", runId: `hist:${KEY}:${T0}` });
    expect(end.payload).toMatchObject({
      phase: "end",
      runId: `hist:${KEY}:${T0}`,
      ts: T0 + 4000,
    });
  });

  it("each turn gets its own run; one whose reply never landed is closed by the next question", () => {
    const entries = historyEntriesOf(
      KEY,
      [
        user("一", T0),
        reply(T0 + 10, "好的"),
        user("二", T0 + 5000),
        call(T0 + 5010),
        // No reply after that call: a crash, or a stop without a word.
        user("三", T0 + 9000),
        reply(T0 + 9010, "三的回复"),
      ],
      CUTOFF,
    );
    expect(outline(entries.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "chat:final",
      "sessions.changed:end",
      "sessions.changed:start",
      "agent:start",
      "sessions.changed:end",
      "sessions.changed:start",
      "chat:final",
      "sessions.changed:end",
    ]);
    const runs = entries.map(
      (entry) => (entry.frame as { payload: { runId?: string } }).payload.runId,
    );
    expect(new Set(runs)).toEqual(
      new Set([`hist:${KEY}:${T0}`, `hist:${KEY}:${T0 + 5000}`, `hist:${KEY}:${T0 + 9000}`]),
    );
  });

  it("a failed turn ends in the error and no end; a stopped one in the abort", () => {
    const failed = historyEntriesOf(
      KEY,
      [
        user("x", T0),
        reply(T0 + 10, "", {
          stopReason: "error",
          errorMessage: "429: rate limited",
          durationMs: 5000,
        }),
      ],
      CUTOFF,
    );
    expect(outline(failed.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "chat:error",
    ]);
    // A failed call's words are often only in its error (four rate-limited retries read
    // 「出错」 and nothing else, live 2026-12-22): the wall's row says them.
    const message = (failed[1]!.frame as { payload: { message: { content: unknown } } }).payload
      .message;
    expect(message.content).toEqual([{ type: "text", text: "429: rate limited" }]);
    const stopped = historyEntriesOf(
      KEY,
      [user("y", T0), reply(T0 + 10, "写了一半", { stopReason: "aborted" })],
      CUTOFF,
    );
    expect(outline(stopped.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "chat:aborted",
    ]);
  });

  it("a turn the agent retried is one wall row per attempt, in order, the last one deciding", () => {
    const attempts = historyEntriesOf(
      KEY,
      [
        user("再试", T0),
        reply(T0 + 10, "", { stopReason: "error", errorMessage: "429", durationMs: 4000 }),
        reply(T0 + 4010, "", { stopReason: "error", errorMessage: "429", durationMs: 4000 }),
        reply(T0 + 8020, "第三次成了", { durationMs: 1000 }),
      ],
      CUTOFF,
    );
    expect(outline(attempts.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "chat:error",
      "sessions.changed:start",
      "chat:error",
      "sessions.changed:start",
      "chat:final",
      "sessions.changed:end",
    ]);
    // Each attempt's row says when its call began; the error sits where the call ended.
    expect(attempts.map((entry) => entry.receivedAt)).toEqual([
      T0,
      T0 + 4010,
      T0 + 4010,
      T0 + 8010,
      T0 + 8020,
      T0 + 9020,
      T0 + 9020,
    ]);
  });

  it("nothing of a turn that ended at or after the connection: the page saw that one live", () => {
    const entries = historyEntriesOf(
      KEY,
      [
        user("旧", T0),
        reply(T0 + 10, "旧的回复"),
        user("新", CUTOFF - 100),
        reply(CUTOFF + 500, "新的回复"),
      ],
      CUTOFF,
    );
    // The new question's turn is the connection's own: it opens no run here, or the timeline
    // would draw a run that never ends beside the live one.
    expect(outline(entries.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "chat:final",
      "sessions.changed:end",
    ]);
  });

  it("a tail that ends in an open turn keeps that turn's edges as wall rows but opens no run", () => {
    const entries = historyEntriesOf(
      KEY,
      [user("问", T0), call(T0 + 10), result(T0 + 1010)],
      CUTOFF,
    );
    expect(outline(entries.map((entry) => entry.frame))).toEqual(["agent:start", "agent:result"]);
  });

  it("a tail that starts in the middle of a turn (the question is beyond the 60 rows) still shows the rest", () => {
    const entries = historyEntriesOf(
      KEY,
      [call(T0), result(T0 + 1010), reply(T0 + 2000, "接着说")],
      CUTOFF,
    );
    expect(outline(entries.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "agent:start",
      "agent:result",
      "chat:final",
      "sessions.changed:end",
    ]);
  });

  // D2 (.goal/SPEC-needs-you-activity.md §3): the diary's card says why a run happened — the
  // user's words, one line, read off the transcript (the live frames carry none).
  it("a turn's start frame carries the user's words: one line, the stored turn's envelope dropped", () => {
    // A user's turn as the transcript stores it for the model: the envelope, the per-turn
    // context, then the stamped words (ui/src/domain/timeline.test.ts keeps one like it).
    const stored = [
      "Sender (untrusted metadata):",
      "```json",
      '{"label":"operator","id":"operator"}',
      "```",
      "",
      "## Current Mode: Hybrid",
      "Execute the task first, then offer a brief relevant insight",
      "",
      "[Thu 2026-12-24 20:22 GMT+8] 帮我看下 README 讲了什么",
      "再总结一下要点",
    ].join("\n");
    const startsOf = (rows: ChatMessageRow[]) =>
      historyEntriesOf(KEY, rows, CUTOFF)
        .filter((entry) => outline([entry.frame])[0] === "sessions.changed:start")
        .map((entry) => (entry.frame as { payload: Record<string, unknown> }).payload.userText);
    expect(
      startsOf([
        user(stored, T0),
        reply(T0 + 2000, "好"),
        user("第二句\n换行", T0 + 3000),
        reply(T0 + 5000, "好"),
      ]),
    ).toEqual(["帮我看下 README 讲了什么", "第二句"]);
    // A turn the tail cut at the head has no words to say.
    expect(startsOf([call(T0 + 10), reply(T0 + 2000, "好")])).toEqual([""]);
    // A turn the tail leaves open loses its start frame (the timeline must not read it as a run
    // that never closes): its words ride on the tool frames, so the diary's card still says them
    // (a lab card asked 「周报发到哪？」 with no why, 2026-12-31).
    const [openTool] = historyEntriesOf(KEY, [user("问一下周报", T0), call(T0 + 10)], CUTOFF);
    expect((openTool.frame as { payload: Record<string, unknown> }).payload).toMatchObject({
      stream: "tool",
      userText: "问一下周报",
    });
  });

  // D3 (.goal/SPEC-needs-you-activity.md §3): a turn the gateway started itself — a heartbeat,
  // a cron — is flagged with its reason and carries no words; the away summary leaves it out.
  it("a turn the gateway started itself is flagged with its reason and carries no words", () => {
    const beat = [
      "System: [Thu 2026-12-31 20:00:00 GMT+8] heartbeat due",
      "",
      "Read HEARTBEAT.md if it exists",
      "Check it and act on it.",
      "",
      "Current time: 2026-12-31 20:00:00 GMT+8",
    ].join("\n");
    const [beatStart] = historyEntriesOf(KEY, [user(beat, T0), reply(T0 + 2000, "没事")], CUTOFF);
    expect((beatStart.frame as { payload: Record<string, unknown> }).payload).toMatchObject({
      phase: "start",
      system: true,
      reason: "heartbeat",
      userText: "",
    });
    const timer = [
      "System: [Thu 2026-12-31 08:00:00 GMT+8] cron 日报",
      "",
      "A scheduled cron event was triggered",
      "Name: 日报",
      "",
      "Current time: 2026-12-31 08:00:00 GMT+8",
    ].join("\n");
    const [timerStart] = historyEntriesOf(KEY, [user(timer, T0), reply(T0 + 2000, "好")], CUTOFF);
    expect((timerStart.frame as { payload: Record<string, unknown> }).payload).toMatchObject({
      system: true,
      reason: "cron",
    });
    // A person's turn behind queued events is still the person's: words kept, not a system turn.
    const mixed = `${beat.split("\n").slice(0, 2).join("\n")}\n帮我看下 README`.replace(
      /Current time:[\s\S]*$/,
      "",
    );
    const [mine] = historyEntriesOf(KEY, [user(mixed, T0), reply(T0 + 2000, "好")], CUTOFF);
    expect((mine.frame as { payload: Record<string, unknown> }).payload).toMatchObject({
      system: false,
      reason: null,
      userText: "帮我看下 README",
    });
  });

  // D4 (.goal/SPEC-needs-you-activity.md §3): after a reconnect only the turns that began since
  // the buffer's last moment are read — except a live run still open, which the read closes
  // under the live run's own id (its words come with it), so one turn is never two runs.
  it("a windowed read takes only the turns that began since, and closes an open live run under its own id", () => {
    const rows = [
      user("早的", T0),
      reply(T0 + 2000, "早回"),
      user("晚的", T0 + 100_000),
      reply(T0 + 102_000, "晚回"),
      user("开着的", T0 + 200_000),
      call(T0 + 200_010),
    ];
    const since = T0 + 50_000;
    const [lateStart, ...late] = historyEntriesOf(KEY, rows, CUTOFF, { since });
    expect((lateStart.frame as { payload: { userText: string } }).payload.userText).toBe("晚的");
    expect(outline([lateStart.frame, ...late.map((entry) => entry.frame)])).toEqual([
      "sessions.changed:start",
      "chat:final",
      "sessions.changed:end",
      "agent:start",
    ]);
    // A live run that began at that turn's first row: the turn is read under the live id, and
    // its start frame stays (the live frames opened the run but never saw the words).
    const adopted = historyEntriesOf(KEY, rows, CUTOFF, {
      since,
      liveRuns: [{ runId: "live1", sessionKey: KEY, startedAt: T0 + 200_000 + 900 }],
    });
    expect(outline(adopted.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "chat:final",
      "sessions.changed:end",
      "sessions.changed:start",
      "agent:start",
    ]);
    expect((adopted[3]!.frame as { payload: Record<string, unknown> }).payload).toMatchObject({
      runId: "live1",
      userText: "开着的",
    });
    expect((adopted[4]!.frame as { payload: { runId: string } }).payload.runId).toBe("live1");
  });

  it("a thought-only reply closes its turn without a wall row", () => {
    const entries = historyEntriesOf(
      KEY,
      [
        user("想一下", T0),
        reply(T0 + 10, "", { content: [{ type: "thinking", thinking: "…" }], stopReason: "stop" }),
      ],
      CUTOFF,
    );
    expect(outline(entries.map((entry) => entry.frame))).toEqual([
      "sessions.changed:start",
      "sessions.changed:end",
    ]);
  });
});

describe("backfillSessionsOf", () => {
  it("the conversations touched in the wall's day that have a transcript, freshest first, at most twelve", () => {
    const rows = Object.fromEntries(
      Array.from({ length: 15 }, (_, index) => [
        `k${index}`,
        { key: `k${index}`, updatedAt: CUTOFF - index * 1000, sessionId: `s${index}` },
      ]),
    );
    const keys = backfillSessionsOf(
      {
        ...rows,
        gone: { key: "gone", updatedAt: CUTOFF, sessionId: undefined },
        old: { key: "old", updatedAt: T0 - 3 * 86_400_000, sessionId: "old" },
      },
      CUTOFF,
    );
    expect(keys).toHaveLength(12);
    expect(keys[0]).toBe("k0");
    expect(keys.at(-1)).toBe("k11");
    expect(keys).not.toContain("gone");
    expect(keys).not.toContain("old");
  });
});

describe("backfillActivity", () => {
  const KEY_A = "agent:writer:main";

  function rig(rows: Record<string, { key: string; updatedAt: number; sessionId?: string }>) {
    const bots = createBotsStore();
    bots.getState().sessionSnapshot(
      Object.values(rows).map((row) => ({
        key: row.key,
        kind: "direct",
        updatedAt: row.updatedAt,
        sessionId: row.sessionId,
      })),
    );
    return { bots, activity: createActivityBuffer() };
  }

  /** A request mock with the gateway's generic signature. */
  function mockRequest(impl: (method: string, params?: unknown) => Promise<unknown>) {
    const mock = vi.fn(impl);
    return { mock, request: mock as GatewayRequest };
  }

  it("reads each recent conversation's tail once and hands the frames to the buffer, oldest first", async () => {
    const stores = rig({
      [KEY]: { key: KEY, updatedAt: CUTOFF - 1000, sessionId: "s1" },
      [KEY_A]: { key: KEY_A, updatedAt: CUTOFF - 2000, sessionId: "s2" },
    });
    const { mock, request } = mockRequest(async (method, params) => {
      if (method !== "chat.history") {
        throw new Error(`unexpected ${method}`);
      }
      const { sessionKey } = params as { sessionKey: string };
      return {
        messages:
          sessionKey === KEY
            ? [user("一", T0), reply(T0 + 10, "好")]
            : [user("二", T0 - 5000), reply(T0 - 4990, "也好")],
      };
    });
    const result = await backfillActivity(stores, request, CUTOFF, CUTOFF);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(mock).toHaveBeenCalledWith("chat.history", {
      sessionKey: KEY,
      limit: 60,
      maxChars: 20_000,
    });
    // Two turns × (start, final, end).
    expect(result).toEqual({ sessions: 2, entries: 6, failed: 0 });
    expect(stores.activity.backfillCount()).toBe(6);
    expect(stores.activity.backfilled()).toBe(true);
    const times = stores.activity.items().map((entry) => entry.receivedAt);
    expect(times).toEqual([...times].toSorted((a, b) => a - b));
    expect(times[0]).toBe(T0 - 5000);
  });

  it("a window is handed through: a read after a reconnect adds the turns since the buffer's last moment", async () => {
    const stores = rig({ [KEY]: { key: KEY, updatedAt: CUTOFF - 1000, sessionId: "s1" } });
    stores.activity.backfill([
      { receivedAt: T0 - 5000, frame: { type: "event", event: "x", payload: {} } as GatewayFrame },
    ]);
    const { request } = mockRequest(async () => ({
      messages: [
        user("早的", T0 - 4000),
        reply(T0 - 3000, "早回"),
        user("晚的", T0),
        reply(T0 + 10, "晚回"),
      ],
    }));
    const result = await backfillActivity(stores, request, CUTOFF, CUTOFF, {
      since: T0 - 1000,
      liveRuns: [],
    });
    expect(result).toEqual({ sessions: 1, entries: 3, failed: 0 });
    expect(stores.activity.backfillCount()).toBe(4);
  });

  it("a conversation that was deleted meanwhile costs only itself", async () => {
    const stores = rig({
      [KEY]: { key: KEY, updatedAt: CUTOFF - 1000, sessionId: "s1" },
      [KEY_A]: { key: KEY_A, updatedAt: CUTOFF - 2000, sessionId: "s2" },
    });
    const { request } = mockRequest(async (method, params) => {
      if ((params as { sessionKey: string }).sessionKey === KEY_A) {
        throw new Error("session not found");
      }
      expect(method).toBe("chat.history");
      return { messages: [user("一", T0), reply(T0 + 10, "好")] };
    });
    const result = await backfillActivity(stores, request, CUTOFF, CUTOFF);
    expect(result).toEqual({ sessions: 2, entries: 3, failed: 1 });
    expect(stores.activity.backfillCount()).toBe(3);
    expect(stores.activity.backfilled()).toBe(true);
  });

  it("when nothing comes back the buffer is left alone and the read does not count as done", async () => {
    const stores = rig({ [KEY]: { key: KEY, updatedAt: CUTOFF - 1000, sessionId: "s1" } });
    const live = { type: "event", event: "chat", payload: { state: "final" } } as GatewayFrame;
    stores.activity.push(live, CUTOFF + 1000);
    const { request } = mockRequest(async () => {
      throw new Error("gateway not connected");
    });
    const result = await backfillActivity(stores, request, CUTOFF, CUTOFF);
    expect(result).toEqual({ sessions: 1, entries: 0, failed: 1 });
    expect(stores.activity.backfillCount()).toBe(0);
    expect(stores.activity.backfilled()).toBe(false);
    expect(stores.activity.items().map((entry) => entry.frame)).toEqual([live]);
  });
});

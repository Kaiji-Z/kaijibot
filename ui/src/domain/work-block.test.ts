import { describe, expect, it } from "vitest";
import type { ChatMessageRow } from "../rpc/chat.ts";
import { formatStepSummary, summarizeRun, type StepTranslator } from "./run-steps.ts";
import type { PendingTurn, RunView, WorkPart } from "./types.ts";
import { argsTextOf, buildWorkTimeline, retryTextOf, turnsOf, workOfTurn } from "./work-block.ts";

// Spec §14.5: a turn's work is read off its transcript rows — the same while it runs and after
// a reload. The rows below are the ones the isolated gateway wrote for a real turn on
// 2026-12-21 (evidence R36: read AGENTS.md → answer), with their times and `durationMs`.

const text = (value: string): ChatMessageRow["content"] => [{ type: "text", text: value }];

const userRow: ChatMessageRow = {
  role: "user",
  content: "请读取工作区根目录下的 AGENTS.md",
  timestamp: 1000,
  messageId: "u1",
};
const callRow: ChatMessageRow = {
  role: "assistant",
  content: [
    { type: "toolCall", id: "call_1", name: "read", arguments: { path: "AGENTS.md", limit: 5 } },
  ],
  stopReason: "toolUse",
  timestamp: 1016,
  durationMs: 2290,
  provider: "zai",
  messageId: "a1",
};
const resultRow: ChatMessageRow = {
  role: "toolResult",
  content: text("# AGENTS.md - Your Workspace\n\nThis folder is home."),
  timestamp: 1032,
  toolCallId: "call_1",
  toolName: "read",
  isError: false,
  messageId: "t1",
};
const finalRow: ChatMessageRow = {
  role: "assistant",
  content: text("第一行标题是：**# AGENTS.md - Your Workspace**"),
  stopReason: "stop",
  timestamp: 1048,
  durationMs: 1987,
  provider: "zai",
  messageId: "a2",
};
const recorded = [userRow, callRow, resultRow, finalRow];

// A user's turn as the transcript stores it for the model (session file 2026-11-28): the
// envelope, the per-turn context — the cognitive layer's mode section, on every turn since the
// prompt-cache split — then the stamped words.
const storedTurn: ChatMessageRow = {
  role: "user",
  content: [
    "Sender (untrusted metadata):",
    "```json",
    '{"label":"operator","id":"operator"}',
    "```",
    "",
    "## Current Mode: Hybrid",
    "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
    "if one naturally emerges from the context.",
    "Keep insights concise unless the user engages with them.",
    "",
    "[Sat 2026-11-28 12:22 GMT+8] 请读取工作区根目录下的 AGENTS.md",
  ].join("\n"),
  timestamp: 12_000,
  messageId: "u2",
};

const running = (over: Partial<RunView> = {}): RunView => ({
  runId: "r1",
  sessionKey: "agent:main:main",
  startedAt: 1010,
  state: "running",
  steps: [],
  children: [],
  ...over,
});

const kinds = (parts: WorkPart[]) => parts.map((part) => part.kind);

describe("workOfTurn", () => {
  it("reads the recorded turn: a thought with only its time, the tool with its result, the reply last", () => {
    const work = workOfTurn([callRow, resultRow, finalRow]);
    expect(kinds(work.parts)).toEqual(["thinking", "tool"]);
    const thought = work.parts[0];
    expect(thought).toMatchObject({ kind: "thinking", text: "", startedAt: 1016, endedAt: 3306 });
    expect(work.parts[1]).toMatchObject({
      kind: "tool",
      callId: "call_1",
      name: "read",
      args: { path: "AGENTS.md", limit: 5 },
      argsText: "path=AGENTS.md limit=5",
      startedAt: 3306,
      status: "done",
      result: "# AGENTS.md - Your Workspace\n\nThis folder is home.",
    });
    expect(work.final).toBe("第一行标题是：**# AGENTS.md - Your Workspace**");
    expect(work.finalRow).toBe(finalRow);
    expect(work.hasWork).toBe(true);
    expect(work.thinkingMs).toBe(2290);
  });

  it("a reply with nothing before it is no work", () => {
    const work = workOfTurn([finalRow]);
    expect(work.parts).toEqual([]);
    expect(work.hasWork).toBe(false);
    expect(work.final).toBe("第一行标题是：**# AGENTS.md - Your Workspace**");
  });

  it("what the bot said between tools is a part; only the last reply is the reply", () => {
    const between: ChatMessageRow = {
      role: "assistant",
      content: text("我先读一下这个文件。"),
      stopReason: "toolUse",
      timestamp: 1010,
      durationMs: 900,
      messageId: "a0",
    };
    const work = workOfTurn([between, callRow, resultRow, finalRow]);
    expect(kinds(work.parts)).toEqual(["text", "thinking", "tool"]);
    expect(work.parts[0]).toMatchObject({ kind: "text", text: "我先读一下这个文件。" });
    expect(work.finalRow).toBe(finalRow);
    // The clock walks the calls: the thought before the tool starts where the first call ended
    // (its 900 ms went to the reply in between, not to thinking).
    expect(work.parts[1]).toMatchObject({ kind: "thinking", startedAt: 1910 });
    expect(work.thinkingMs).toBe(2290);
  });

  it("a tool parked for an approval says so and names it", () => {
    const exec: ChatMessageRow = {
      ...callRow,
      content: [
        { type: "toolCall", id: "call_9", name: "exec", arguments: { command: "echo hi" } },
      ],
    };
    const parked: ChatMessageRow = {
      ...resultRow,
      toolCallId: "call_9",
      toolName: "exec",
      content: text("Approval required (id 530148ee, full 530148e…"),
    };
    const work = workOfTurn([exec, parked]);
    expect(work.parts[1]).toMatchObject({
      kind: "tool",
      callId: "call_9",
      name: "exec",
      status: "waiting",
      approvalId: "530148ee",
    });
  });

  it("a failed tool is an error; a thought the transcript kept carries its words", () => {
    const thought: ChatMessageRow = {
      ...callRow,
      content: [
        { type: "thinking", thinking: "用户要看第一行。先读文件。" },
        {
          type: "toolCall",
          id: "call_1",
          name: "read",
          arguments: { path: "AGENTS.md", limit: 5 },
        },
      ],
    };
    const failed: ChatMessageRow = {
      ...resultRow,
      isError: true,
      content: text("ENOENT: no such file"),
    };
    const work = workOfTurn([thought, failed]);
    expect(work.parts[0]).toMatchObject({
      kind: "thinking",
      text: "用户要看第一行。先读文件。",
      endedAt: 3306,
    });
    expect(work.parts[1]).toMatchObject({
      status: "error",
      isError: true,
      result: "ENOENT: no such file",
    });
  });

  it("a result whose call fell outside the window still counts as work", () => {
    const work = workOfTurn([resultRow, finalRow]);
    expect(work.parts).toEqual([
      expect.objectContaining({ kind: "tool", callId: "call_1", name: "read", status: "done" }),
    ]);
  });
});

describe("turnsOf", () => {
  it("the user's row opens a turn; the copy the gateway re-persists does not", () => {
    const mirror: ChatMessageRow = {
      role: "user",
      content:
        'Sender (untrusted metadata):\n```json\n{"id":"operator"}\n```\n\n[Mon 2026-12-21 22:37 GMT+8] 请读取工作区根目录下的 AGENTS.md',
      timestamp: 12_000,
      messageId: "u2",
    };
    const turns = turnsOf([userRow, callRow, mirror, resultRow, finalRow]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.user).toBe(userRow);
    expect(turns[0]?.rows.map((row) => row.messageId)).toEqual(["a1", "t1", "a2"]);
  });

  it("a stored turn with the per-turn context in it is the same message, not a second turn", () => {
    // It used to read as another bubble: 「Current Mode: Hybrid …」 and then the user's words.
    const turns = turnsOf([userRow, callRow, storedTurn, resultRow, finalRow]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.user).toBe(userRow);
    expect(turns[0]?.rows.map((row) => row.messageId)).toEqual(["a1", "t1", "a2"]);
  });

  it("a retry re-sends the words out of such a turn, not the context", () => {
    const refused: ChatMessageRow = { ...finalRow, content: [], stopReason: "error" };
    expect(retryTextOf([storedTurn, refused])).toBe("请读取工作区根目录下的 AGENTS.md");
  });

  it("rows above the first user row are a turn of their own", () => {
    const turns = turnsOf([
      { ...callRow, timestamp: 500 },
      { ...resultRow, timestamp: 532 },
      userRow,
      finalRow,
    ]);
    expect(turns.map((turn) => turn.user?.messageId ?? null)).toEqual([null, "u1"]);
    expect(turns[0]?.rows.map((row) => row.messageId)).toEqual(["a1", "t1"]);
  });
});

describe("buildWorkTimeline", () => {
  it("a turn that did work gets one block after the user's message, the reply follows, nothing is said twice", () => {
    const entries = buildWorkTimeline({ rows: recorded, runs: [], finals: {} });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
    expect(entries[0]).toMatchObject({ role: "user" });
    const block = entries[1];
    expect(block?.kind === "activity" && block.block?.parts.map((part) => part.kind)).toEqual([
      "thinking",
      "tool",
    ]);
    expect(entries[2]).toMatchObject({
      role: "assistant",
      text: "第一行标题是：**# AGENTS.md - Your Workspace**",
    });
  });

  it("the block's run counts the turn's tools for the summary line", () => {
    const entries = buildWorkTimeline({ rows: recorded, runs: [], finals: {} });
    const block = entries[1];
    if (block?.kind !== "activity") {
      throw new Error("expected the block");
    }
    expect(summarizeRun(block.run).files).toBe(1);
    expect(block.run.state).toBe("done");
    expect(block.block?.thinkingMs).toBe(2290);
    expect(block.run.startedAt).toBe(1016);
  });

  it("a plain turn is untouched", () => {
    const entries = buildWorkTimeline({ rows: [userRow, finalRow], runs: [], finals: {} });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "message"]);
  });

  it("the run the page watched carries the turn's parts, the tool's exact times, and its own state", () => {
    const run = running({
      endedAt: 5200,
      state: "done",
      steps: [
        {
          id: "tool:call_1",
          kind: "tool",
          toolName: "read",
          title: "read first 5 lines of AGENTS.md",
          startedAt: 3300,
          endedAt: 3480,
          status: "done",
        },
      ],
    });
    const entries = buildWorkTimeline({ rows: recorded, runs: [run], finals: {} });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
    const block = entries[1];
    expect(block?.kind === "activity" && block.block?.state).toBe("done");
    expect(block?.kind === "activity" && block.block?.parts[1]).toMatchObject({
      status: "done",
      startedAt: 3300,
      endedAt: 3480,
      title: "read first 5 lines of AGENTS.md",
    });
  });

  it("while the run is live, a tool with no result yet is running; one the rows do not carry yet is listed", () => {
    const run = running({
      steps: [
        { id: "tool:call_1", kind: "tool", toolName: "read", startedAt: 3300, status: "running" },
        {
          id: "tool:call_2",
          kind: "tool",
          toolName: "exec",
          title: "run pnpm test",
          startedAt: 3500,
          status: "running",
        },
      ],
    });
    const entries = buildWorkTimeline({ rows: [userRow, callRow], runs: [run], finals: {} });
    const block = entries[1];
    const parts = block?.kind === "activity" ? block.block?.parts : undefined;
    const tools = parts?.filter((part) => part.kind === "tool");
    expect(tools?.map((part) => part.kind === "tool" && [part.callId, part.status])).toEqual([
      ["call_1", "running"],
      ["call_2", "running"],
    ]);
  });

  it("a parked tool stays parked while the run's own end of it reads 「blocked」", () => {
    const exec: ChatMessageRow = {
      ...callRow,
      content: [
        { type: "toolCall", id: "call_9", name: "exec", arguments: { command: "echo hi" } },
      ],
    };
    const parked: ChatMessageRow = {
      ...resultRow,
      toolCallId: "call_9",
      toolName: "exec",
      content: text("Approval required (id 530148ee, full 530148e…"),
    };
    const run = running({
      steps: [
        {
          id: "command:call_9",
          kind: "command",
          toolName: "exec",
          startedAt: 3300,
          endedAt: 3400,
          status: "error",
          isError: true,
        },
      ],
    });
    const entries = buildWorkTimeline({ rows: [userRow, exec, parked], runs: [run], finals: {} });
    const block = entries[1];
    expect(block?.kind === "activity" && block.block?.parts[1]).toMatchObject({
      status: "waiting",
      approvalId: "530148ee",
    });
  });

  it("a turn still going that the page never saw start reads as running", () => {
    const entries = buildWorkTimeline({
      rows: [userRow, callRow],
      runs: [],
      finals: {},
      sessionKey: "agent:main:main",
      sessionRunning: true,
    });
    const block = entries[1];
    expect(block?.kind === "activity" && block.block?.state).toBe("running");
    expect(block?.kind === "activity" && block.run.botId).toBe("main");
    expect(block?.kind === "activity" && block.block?.parts[1]).toMatchObject({
      status: "running",
    });
  });

  it("what the bot said between tools sits in the block, not on the list", () => {
    const between: ChatMessageRow = {
      role: "assistant",
      content: text("我先读一下这个文件。"),
      stopReason: "toolUse",
      timestamp: 1010,
      messageId: "a0",
    };
    const entries = buildWorkTimeline({
      rows: [userRow, between, callRow, resultRow, finalRow],
      runs: [],
      finals: {},
    });
    expect(entries.filter((entry) => entry.kind === "message").map((entry) => entry.text)).toEqual([
      "请读取工作区根目录下的 AGENTS.md",
      "第一行标题是：**# AGENTS.md - Your Workspace**",
    ]);
    const block = entries[1];
    expect(block?.kind === "activity" && block.block?.parts.map((part) => part.kind)).toEqual([
      "text",
      "thinking",
      "tool",
    ]);
  });

  it("turns the gateway wrote stay out of the block", () => {
    const brief: ChatMessageRow = {
      role: "user",
      content: "[Evolution Signal] a complex task just finished",
      timestamp: 900,
      messageId: "g1",
    };
    const entries = buildWorkTimeline({ rows: [brief, ...recorded], runs: [], finals: {} });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
    expect(entries[0]).toMatchObject({ role: "user", messageId: "u1" });
  });

  const sent = (over: Partial<PendingTurn> = {}): PendingTurn => ({
    localId: "l1",
    text: "请读取工作区根目录下的 AGENTS.md",
    at: 5000,
    runId: "r9",
    echoed: false,
    steer: false,
    ...over,
  });

  it("a steer is on the list at once too, as words alone — it queues no turn of its own", () => {
    const entries = buildWorkTimeline({
      rows: [userRow, callRow],
      runs: [running({ runId: "r1", startedAt: 1010 })],
      finals: {},
      sessionKey: "agent:main:main",
      pendingTurn: sent({ text: "顺便看看 README", runId: null, steer: true }),
    });
    expect(entries.slice(-1)).toEqual([
      expect.objectContaining({
        kind: "message",
        role: "user",
        text: "顺便看看 README",
        pending: true,
      }),
    ]);
    expect(entries.filter((entry) => entry.kind === "activity")).toHaveLength(1);
  });

  it("a turn that only answered leaves no block once it is over; its time goes on its reply", () => {
    const plain: ChatMessageRow = {
      ...finalRow,
      content: text("你好！有什么可以帮你？"),
      messageId: "a9",
    };
    const done = running({ state: "done", startedAt: 1000, endedAt: 42_000 });
    const entries = buildWorkTimeline({ rows: [userRow, plain], runs: [done], finals: {} });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "message"]);
    expect(entries[1]).toMatchObject({
      role: "assistant",
      text: "你好！有什么可以帮你？",
      durationMs: 41_000,
    });
    // While the answer is still coming the same turn has its block; a failure keeps its card.
    expect(
      buildWorkTimeline({ rows: [userRow], runs: [running()], finals: {} }).map(
        (entry) => entry.kind,
      ),
    ).toEqual(["message", "activity"]);
    expect(
      buildWorkTimeline({
        rows: [userRow],
        runs: [running({ state: "failed", endedAt: 42_000 })],
        finals: {},
      }).map((entry) => entry.kind),
    ).toEqual(["message", "activity"]);
  });

  it("after a reload the reply still says its time — off its own row, when no run is left to tell", () => {
    const plain: ChatMessageRow = {
      ...finalRow,
      content: text("你好！有什么可以帮你？"),
      messageId: "a9",
    };
    // Runs live in memory only: from the rows alone a plain turn's time is its reply call's own.
    const entries = buildWorkTimeline({ rows: [userRow, plain], runs: [], finals: {} });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "message"]);
    expect(entries[1]).toMatchObject({ role: "assistant", durationMs: 1987 });
    // A turn that had work keeps its time on its block; its reply carries none.
    const withWork = buildWorkTimeline({ rows: recorded, runs: [], finals: {} });
    expect(withWork.map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
    expect(withWork.at(-1)).not.toHaveProperty("durationMs");
    // A reply row without a time of its own says none.
    const [untimed] = buildWorkTimeline({
      rows: [userRow, { ...plain, durationMs: undefined }],
      runs: [],
      finals: {},
    }).slice(1);
    expect(untimed).not.toHaveProperty("durationMs");
  });

  // The rows the gateway wrote for the turn stopped from the block at 8.1 s (2026-12-22 03:33,
  // evidence R37): two reads, then a call that carries only its stop reason. No lifecycle end
  // followed the abort, and the session row stayed `running` — so `sessionRunning` is true
  // below, as the page read it before it learned not to believe that row.
  const stoppedRows: ChatMessageRow[] = [
    userRow,
    callRow,
    resultRow,
    {
      ...callRow,
      messageId: "a3",
      content: [
        {
          type: "toolCall",
          id: "call_2",
          name: "read",
          arguments: { path: "AGENTS.md", offset: 30 },
        },
      ],
      timestamp: 3400,
      durationMs: 1841,
    },
    { ...resultRow, messageId: "t2", toolCallId: "call_2", timestamp: 5251, content: text("…") },
    {
      role: "assistant",
      content: [],
      stopReason: "aborted",
      timestamp: 5241,
      durationMs: 177,
      messageId: "a4",
    },
  ];

  it("a turn that was stopped is a block marked stopped after a reload too, whatever the session row says", () => {
    const entries = buildWorkTimeline({
      rows: stoppedRows,
      runs: [],
      finals: {},
      sessionRunning: true,
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity"]);
    expect(entries[1]).toMatchObject({
      runId: "history:u1",
      run: expect.objectContaining({ state: "aborted" }),
      block: expect.objectContaining({ state: "aborted" }),
    });
    const block = entries[1];
    if (block?.kind !== "activity") {
      throw new Error("expected the block");
    }
    expect(block.block?.parts.map((part) => part.kind)).toEqual([
      "thinking",
      "tool",
      "thinking",
      "tool",
    ]);
    // Both reads came back before the stop; nothing is left in progress.
    expect(block.block?.parts.every((part) => part.kind !== "tool" || part.status === "done")).toBe(
      true,
    );
  });

  it("a turn whose call was refused is a failed block after a reload, with the provider's words", () => {
    const refused: ChatMessageRow = {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage: '429: {"code":"1308","message":"已达到 5 小时的使用上限。"}',
      timestamp: 2265,
      durationMs: 359,
      messageId: "c5e75309",
    };
    const entries = buildWorkTimeline({ rows: [userRow, refused], runs: [], finals: {} });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity"]);
    expect(entries[1]).toMatchObject({
      run: expect.objectContaining({
        state: "failed",
        errorText: '429: {"code":"1308","message":"已达到 5 小时的使用上限。"}',
      }),
      block: expect.objectContaining({ state: "failed", parts: [] }),
    });
  });

  // Live capture 2026-12-22 (evidence R37): while a reply streams, the gateway saves it again and
  // again — each save its own row, words alone, no id — and the transcript's own row of the final
  // call (the one with its thought, its stop reason and its time) stands BEFORE its saves by
  // timestamp. A fold that dropped any row a later row starts with threw that row away, so the
  // block live lacked the thought the same turn showed after a reload.
  const replyRow: ChatMessageRow = {
    ...finalRow,
    messageId: "a9",
    timestamp: 3710,
    durationMs: 1787,
    content: [
      { type: "thinking", thinking: "结论如下。" },
      { type: "text", text: "逐个结论：\n\n1. **AGENTS.md**：好。" },
    ],
  };
  const REPLY = "逐个结论：\n\n1. **AGENTS.md**：好。";
  const saves = (from: number): ChatMessageRow[] =>
    ["逐", "逐个结论：\n\n1. **AGENTS.md**", REPLY].map((words, index) => ({
      role: "assistant",
      content: text(words),
      timestamp: from + index * 150,
    }));
  const kindsOf = (rows: ChatMessageRow[]): string[] => {
    const turn = turnsOf(rows).at(-1);
    return workOfTurn(turn?.rows ?? []).parts.map((part) => part.kind);
  };

  it("the saves of a streaming reply are one row with the reply: the final call's thought is not lost live", () => {
    const entries = buildWorkTimeline({
      rows: [userRow, callRow, replyRow, ...saves(3782)],
      runs: [],
      finals: {},
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
    const block = entries[1];
    if (block?.kind !== "activity") {
      throw new Error("expected the block");
    }
    expect(block.block?.parts.map((part) => part.kind)).toEqual(["thinking", "tool", "thinking"]);
    expect(block.block?.parts[2]).toMatchObject({
      kind: "thinking",
      text: "结论如下。",
      startedAt: 3306,
      endedAt: 5093,
    });
    expect(block.block?.thinkingMs).toBe(2290 + 1787);
    // The reply is said once, in the transcript's layout.
    expect(entries[2]).toMatchObject({ kind: "message", role: "assistant", text: REPLY });
    expect(
      entries.filter((entry) => entry.kind === "message" && entry.text === REPLY),
    ).toHaveLength(1);
  });

  it("the same when the transcript's row lands after its saves, or a save spaces its words differently", () => {
    expect(kindsOf([userRow, callRow, ...saves(3400), replyRow])).toEqual([
      "thinking",
      "tool",
      "thinking",
    ]);
    const spaced: ChatMessageRow = {
      role: "assistant",
      content: text("逐个结论： 1. **AGENTS.md**：好。"),
      timestamp: 3900,
    };
    expect(kindsOf([userRow, callRow, replyRow, spaced])).toEqual(["thinking", "tool", "thinking"]);
    const turn = turnsOf([userRow, callRow, replyRow, spaced]).at(-1);
    // The longer words win; on a tie the transcript's row keeps its layout.
    expect(workOfTurn(turn?.rows ?? []).final).toBe(REPLY);
  });

  it("what the bot said on the way is not a save of the reply, even when the reply begins with the same words", () => {
    const said: ChatMessageRow = {
      ...callRow,
      content: [
        { type: "text", text: "好的。" },
        { type: "toolCall", id: "call_1", name: "read", arguments: { path: "AGENTS.md" } },
      ],
    };
    const reply: ChatMessageRow = { ...finalRow, content: text("好的。第一行是 # AGENTS.md") };
    const turn = turnsOf([userRow, said, reply]).at(-1);
    const work = workOfTurn(turn?.rows ?? []);
    expect(work.parts.map((part) => part.kind)).toEqual(["thinking", "text", "tool"]);
    expect(work.parts[1]).toMatchObject({ kind: "text", text: "好的。" });
    expect(work.final).toBe("好的。第一行是 # AGENTS.md");
  });

  it("a message just sent is on the list at once, with a block that says it is sent", () => {
    const entries = buildWorkTimeline({
      rows: [finalRow],
      runs: [],
      finals: {},
      sessionKey: "agent:main:main",
      pendingTurn: sent(),
    });
    expect(entries.slice(-2)).toEqual([
      expect.objectContaining({ kind: "message", role: "user", pending: true, messageId: null }),
      expect.objectContaining({
        kind: "activity",
        runId: "r9",
        block: expect.objectContaining({ state: "running", queued: true, parts: [] }),
      }),
    ]);
  });

  it("the gateway's echo does not double the message; the run it started replaces the optimistic block", () => {
    const entries = buildWorkTimeline({
      rows: [userRow, callRow],
      runs: [running({ runId: "r9", startedAt: 6000 })],
      finals: {},
      sessionKey: "agent:main:main",
      pendingTurn: sent({ echoed: true }),
    });
    expect(
      entries.filter((entry) => entry.kind === "activity").map((entry) => entry.runId),
    ).toEqual(["r9"]);
    expect(entries.filter((entry) => entry.kind === "message").map((entry) => entry.text)).toEqual([
      "请读取工作区根目录下的 AGENTS.md",
    ]);
  });

  it("once the turn is over, nothing of the send is left on the list", () => {
    const entries = buildWorkTimeline({
      rows: recorded.map((row) => ({ ...row, timestamp: (row.timestamp ?? 0) + 5000 })),
      runs: [],
      finals: {},
      sessionKey: "agent:main:main",
      pendingTurn: sent({ echoed: true }),
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
  });

  it("args are written as the step detail shows them", () => {
    expect(argsTextOf({ command: "echo hi\nsecond line", path: "a/b.ts" })).toBe(
      "command=echo hi path=a/b.ts",
    );
    expect(argsTextOf(null)).toBe("");
  });

  // The rows the gateway wrote for the turn the model's five-hour cap refused (2026-12-22
  // 00:59, evidence R37): the user's words, then four times an assistant row with no words.
  const refusedRow: ChatMessageRow = {
    role: "assistant",
    content: [],
    stopReason: "error",
    timestamp: 2265,
    durationMs: 359,
    messageId: "c5e75309",
  };

  it("a failed turn keeps the words a retry re-sends: what it left behind is not an answer", () => {
    expect(
      retryTextOf([userRow, refusedRow, { ...refusedRow, messageId: "bcf0fb3b", timestamp: 4665 }]),
    ).toBe("请读取工作区根目录下的 AGENTS.md");
    // After tools that ran before the call was refused, the same.
    expect(retryTextOf([userRow, callRow, resultRow, refusedRow])).toBe(
      "请读取工作区根目录下的 AGENTS.md",
    );
    // A turn the bot answered is not retried from here; nothing said, nothing to re-send.
    expect(retryTextOf(recorded)).toBeNull();
    expect(retryTextOf([])).toBeNull();
  });

  it("the summary line reads the same for a block read off the rows", () => {
    const zh: StepTranslator = (key, vars) =>
      ({
        "step.summary.files": `处理了 ${vars?.count} 个文件`,
        "step.summary.thinking": `想了 ${vars?.duration}`,
        "duration.s": `${vars?.n} 秒`,
      })[key] ?? key;
    const entries = buildWorkTimeline({ rows: recorded, runs: [], finals: {} });
    const block = entries[1];
    if (block?.kind !== "activity") {
      throw new Error("expected the block");
    }
    expect(formatStepSummary(summarizeRun(block.run), zh)).toBe("处理了 1 个文件 · 想了 2 秒");
  });
});

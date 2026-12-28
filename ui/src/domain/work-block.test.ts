import { describe, expect, it } from "vitest";
import type { ChatMessageRow } from "../rpc/chat.ts";
import { formatStepSummary, summarizeRun, type StepTranslator } from "./run-steps.ts";
import { textOfContent } from "./timeline.ts";
import type { PendingTurn, RunView, WorkPart } from "./types.ts";
import {
  argsTextOf,
  buildWorkTimeline,
  callsOfReply,
  editTextOf,
  regenerateTextOf,
  retryTextOf,
  turnsOf,
  workOfTurn,
} from "./work-block.ts";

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

// Two rows the engine really wrote, verbatim off a temporary gateway's transcript on
// 2026-12-25: the evolution-signal turn a 3-tool-call turn raised, and a cron reminder turn.
// The drained `System:` block leads (the bare `System: ` line keeps its trailing space), the
// mode section sits ahead of the prompt, the appended time line ends the row — and the
// evolution prompt came out in English.
const ENGINE_EVOLUTION_SIGNAL_TURN = [
  "System: [2026-12-25 13:18:18 GMT+8] [Evolution Signal] 刚完成的任务涉及 3 次工具调用（3 种），持续 0 秒。",
  "System: ",
  "System: 请根据对话上下文自主判断：这个任务模式是否值得做成可复用技能？",
  "System: 优先检查已有技能是否能覆盖——如果能，用 patch_skill 改进已有技能。",
  "System: 如果确实需要新技能，调用 evaluate_skill_evolution 工具生成技能草稿，然后让用户审核。",
  "System: 如果觉得不值得，忽略即可。",
  "",
  "## Current Mode: Hybrid",
  "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
  "if one naturally emerges from the context.",
  "Keep insights concise unless the user engages with them.",
  "",
  "A skill evolution signal has been received (shown in system messages above). Evaluate the signal and call evaluate_skill_evolution if the pattern is worth saving as a reusable skill. Handle this internally.",
  "Current time: Friday, December 25th, 2026 - 1:18 PM (Asia/Shanghai) / 2026-12-25 05:18 UTC",
].join("\n");
const ENGINE_CRON_REMINDER_TURN = [
  "System: [2026-12-25 13:12:29 GMT+8] 这是一条端到端验证用的临时提醒。",
  "",
  "## Current Mode: Hybrid",
  "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
  "if one naturally emerges from the context.",
  "Keep insights concise unless the user engages with them.",
  "",
  "A scheduled reminder has been triggered. The reminder content is:",
  "",
  "这是一条端到端验证用的临时提醒。",
  "",
  "Handle this reminder internally. Do not relay it to the user unless explicitly requested.",
  "Current time: Friday, December 25th, 2026 - 1:12 PM (Asia/Shanghai) / 2026-12-25 05:12 UTC",
].join("\n");
const engineRow = (stored: string, messageId: string, timestamp: number): ChatMessageRow => ({
  role: "user",
  // The transcript keeps a user row's words as one text block.
  content: text(stored),
  messageId,
  timestamp,
});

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

  // The turn after a stop (a steer aborts the run in flight the same way) opens with the reply
  // path's abort note, ahead of the envelope (temporary gateway, 2026-12-27).
  it("a turn with the abort note in front of it is the same message, read by its words", () => {
    const noted: ChatMessageRow = {
      ...storedTurn,
      content: `Note: The previous agent run was aborted by the user. Resume carefully or ask for clarification.\n\n${storedTurn.content}`,
    };
    const turns = turnsOf([userRow, callRow, noted, resultRow, finalRow]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.user).toBe(userRow);
    expect(turns[0]?.rows.map((row) => row.messageId)).toEqual(["a1", "t1", "a2"]);
    // Alone (after a reload) it opens the turn, and a retry re-sends its words, not the note.
    expect(retryTextOf([noted])).toBe("请读取工作区根目录下的 AGENTS.md");
  });

  it("two turns with the same words stay two after a reload, both rows the stored ones", () => {
    // The copy rule took the second stored row for the gateway's re-persisted copy of the
    // first, and the second reply stood under the first turn.
    const first: ChatMessageRow = { ...storedTurn, messageId: "u1", timestamp: 1000 };
    const again: ChatMessageRow = { ...storedTurn, messageId: "u3", timestamp: 3000 };
    const secondReply: ChatMessageRow = { ...finalRow, messageId: "a3", timestamp: 3100 };
    const turns = turnsOf([first, finalRow, again, secondReply]);
    expect(turns.map((turn) => turn.user?.messageId)).toEqual(["u1", "u3"]);
    expect(turns[0]?.rows.map((row) => row.messageId)).toEqual(["a2"]);
    expect(turns[1]?.rows.map((row) => row.messageId)).toEqual(["a3"]);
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

  it("a stored heartbeat turn starts a turn with no user row; the replies on either side stay apart", () => {
    // Live shape: the drained `System:` events lead, the evolution run prompt follows, the
    // appended current-time line ends the row (heartbeat-runner → drainFormattedSystemEvents
    // + prependEvents + appendCronStyleCurrentTimeLine). The row is the model's and renders
    // no bubble — but it is still where one run ends and the next begins (browser
    // 2026-12-25: joined into the turn before it, the first reply lost its block, its time
    // and its metadata to the evaluation after it).
    const heartbeatTurn: ChatMessageRow = {
      role: "user",
      content: text(
        [
          "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] 刚完成的任务涉及 5 次工具调用",
          "System:",
          "System: 请根据对话上下文自主判断",
          "",
          "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。",
          "Current time: 2026/07/03 19:50 (Asia/Shanghai)",
        ].join("\n"),
      ),
      timestamp: 1500,
      messageId: "hb1",
    };
    const evaluation: ChatMessageRow = {
      role: "assistant",
      content: text("我评估了一下——不值得保存"),
      timestamp: 1600,
      messageId: "a9",
    };
    // The simplified shape and the two rows the engine really wrote (a cron reminder and an
    // evolution signal, transcript capture 2026-12-25).
    const hiddenTurns = [
      heartbeatTurn,
      engineRow(ENGINE_EVOLUTION_SIGNAL_TURN, "hb2", 1500),
      engineRow(ENGINE_CRON_REMINDER_TURN, "hb3", 1500),
    ];
    for (const hidden of hiddenTurns) {
      const turns = turnsOf([userRow, callRow, resultRow, finalRow, hidden, evaluation]);
      expect(
        turns.map((turn) => (turn.user ? textOfContent(turn.user.content) : null)),
        String(hidden.messageId),
      ).toEqual(["请读取工作区根目录下的 AGENTS.md", null]);
      expect(
        turns[0]?.rows.map((row) => row.messageId),
        String(hidden.messageId),
      ).toEqual(["a1", "t1", "a2"]);
      expect(
        turns[1]?.rows.map((row) => row.messageId),
        String(hidden.messageId),
      ).toEqual(["a9"]);
      // Above the first user row it opens nothing: those rows are the orphan turn's, as before.
      expect(
        turnsOf([hidden, evaluation]).map((turn) => turn.user),
        String(hidden.messageId),
      ).toEqual([null]);
    }
  });

  it("a retry re-sends only the words of a mixed row, not the events in front of them", () => {
    const mixed: ChatMessageRow = {
      role: "user",
      content: text(
        "System: [2026-07-03 19:51 GMT+8] exec finished: pnpm build\n\n帮我看看这个报错",
      ),
      timestamp: 1700,
    };
    expect(retryTextOf([userRow, callRow, resultRow, finalRow, mixed])).toBe("帮我看看这个报错");
  });

  it("a mixed row in its stored order — events, envelope, context, stamp — is one turn of the user's words", () => {
    const mixedStored: ChatMessageRow = {
      role: "user",
      content: [
        "System: [2026-07-03 19:51 GMT+8] exec finished: pnpm build",
        "System: exit 0",
        "",
        "Sender (untrusted metadata):",
        "```json",
        '{"label":"operator","id":"operator"}',
        "```",
        "",
        "## Current Mode: Hybrid",
        "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
        "",
        "[Thu 2026-12-24 20:22 GMT+8] 帮我看看这个报错",
      ].join("\n"),
      timestamp: 1700,
      messageId: "u3",
    };
    expect(retryTextOf([userRow, finalRow, mixedStored])).toBe("帮我看看这个报错");
    const turns = turnsOf([userRow, finalRow, mixedStored]);
    expect(turns.map((turn) => turn.user?.messageId)).toEqual(["u1", "u3"]);
    expect(turns[1]?.user && textOfContent(turns[1].user.content)).toBe("帮我看看这个报错");
  });
});

describe("callsOfReply", () => {
  const call = (over: Partial<ChatMessageRow>): ChatMessageRow => ({
    ...callRow,
    content: [{ type: "toolCall", id: "call_9", name: "read", arguments: {} }],
    ...over,
  });
  const reply = (over: Partial<ChatMessageRow>): ChatMessageRow => ({
    ...finalRow,
    content: text("答复"),
    ...over,
  });
  const ids = (rows: ChatMessageRow[]) => rows.map((row) => row.messageId);

  it("a plain reply is its own call", () => {
    const a = reply({ messageId: "a" });
    expect(ids(callsOfReply([userRow, a], a))).toEqual(["a"]);
  });

  it("a reply after a tool loop carries the loop's calls: tools are the same reply still working", () => {
    const c = call({ messageId: "c" });
    const a = reply({ messageId: "a" });
    expect(ids(callsOfReply([userRow, c, resultRow, a], a))).toEqual(["c", "a"]);
  });

  it("a second reply in the same turn does not inherit the first one's spend", () => {
    // Seen in the browser 2026-12-25: the evaluation reply after an evolution signal showed
    // the turn's sum (700 in / 700 out); its own call had been 300 in / 180 out.
    const first = reply({ messageId: "first" });
    const second = reply({ messageId: "second" });
    const rows = [userRow, first, second];
    expect(ids(callsOfReply(rows, first))).toEqual(["first"]);
    expect(ids(callsOfReply(rows, second))).toEqual(["second"]);
  });

  it("a reply with its own tools after an earlier reply starts at those tools", () => {
    const first = reply({ messageId: "first" });
    const c = call({ messageId: "c" });
    const second = reply({ messageId: "second" });
    expect(ids(callsOfReply([userRow, first, c, resultRow, second], second))).toEqual([
      "c",
      "second",
    ]);
  });

  it("words alone with no stop reason (a save of a reply) end the reply they belong to", () => {
    const save = reply({ messageId: undefined, stopReason: undefined, timestamp: 1030 });
    const a = reply({ messageId: "a" });
    expect(ids(callsOfReply([userRow, save, a], a))).toEqual(["a"]);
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

  it("attaches the reply's metadata to the reply entry when the display is on", () => {
    // The reply row carries the fields the gateway persists per model call (usage since
    // always, thinkingLevel stamped at persistence). The context window rides beside them.
    const replyWithMeta: ChatMessageRow = {
      ...finalRow,
      provider: "zai",
      model: "glm-5.4",
      thinkingLevel: "high",
      usage: {
        input: 400,
        output: 520,
        cacheRead: 11200,
        cacheWrite: 0,
        totalTokens: 12120,
        cost: { total: 0.021 },
      },
    };
    const withMeta = buildWorkTimeline({
      rows: [userRow, callRow, resultRow, replyWithMeta],
      runs: [],
      finals: {},
      replyMeta: true,
      contextTokens: 200_000,
    });
    const replyEntry = withMeta.at(-1);
    expect(replyEntry?.kind === "message" && replyEntry.meta).toMatchObject({
      model: "glm-5.4",
      provider: "zai",
      thinkingLevel: "high",
      inputTokens: 400,
      outputTokens: 520,
      cacheReadTokens: 11200,
      contextTokens: 11600,
      contextWindow: 200_000,
      costUsd: 0.021,
    });
  });

  it("attaches no metadata when the display is off (off == pre-change)", () => {
    const replyWithMeta: ChatMessageRow = {
      ...finalRow,
      provider: "zai",
      model: "glm-5.4",
      thinkingLevel: "high",
      usage: { input: 400, output: 520, cacheRead: 11200, cacheWrite: 0, totalTokens: 12120 },
    };
    const off = buildWorkTimeline({
      rows: [userRow, callRow, resultRow, replyWithMeta],
      runs: [],
      finals: {},
    });
    const replyEntry = off.at(-1);
    expect(replyEntry?.kind === "message" && replyEntry.meta).toBeUndefined();
    // Explicitly off behaves the same.
    const explicitOff = buildWorkTimeline({
      rows: [userRow, callRow, resultRow, replyWithMeta],
      runs: [],
      finals: {},
      replyMeta: false,
    });
    const offEntry = explicitOff.at(-1);
    expect(offEntry?.kind === "message" && offEntry.meta).toBeUndefined();
  });

  it("each reply carries its own spend: two replies in one turn are not summed", () => {
    // The stored turn of an evolution signal opens no turn, so its evaluation reply is a
    // second bubble under the same user message. Read off the turn as a whole it showed the
    // sum of both replies (browser, 2026-12-25) — each bubble says what its own calls spent.
    const firstReply: ChatMessageRow = {
      ...finalRow,
      content: text("结论：**9.9 更大**。"),
      timestamp: 2000,
      messageId: "a10",
      durationMs: 8200,
      provider: "zai",
      model: "glm-5.4",
      thinkingLevel: "high",
      usage: {
        input: 400,
        output: 520,
        cacheRead: 11200,
        cacheWrite: 0,
        totalTokens: 12120,
        cost: { total: 0.021 },
      },
    };
    const signal: ChatMessageRow = {
      role: "user",
      content: text(
        [
          "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] 刚完成的任务涉及 5 次工具调用",
          "",
          "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。",
          "Current time: 2026/07/03 19:50 (Asia/Shanghai)",
        ].join("\n"),
      ),
      timestamp: 2100,
      messageId: "hb1",
    };
    const secondReply: ChatMessageRow = {
      role: "assistant",
      content: text("我评估了一下——不值得保存"),
      stopReason: "stop",
      timestamp: 2200,
      messageId: "a11",
      durationMs: 4100,
      provider: "zai",
      model: "glm-5.4",
      usage: { input: 300, output: 180, cacheRead: 11800, cacheWrite: 0, totalTokens: 12280 },
    };
    const entries = buildWorkTimeline({
      rows: [userRow, firstReply, signal, secondReply],
      runs: [],
      finals: {},
      replyMeta: true,
      contextTokens: 200_000,
    });
    const replies = entries.filter(
      (entry) => entry.kind === "message" && entry.role === "assistant",
    );
    expect(replies.map((entry) => (entry.kind === "message" ? entry.text : ""))).toEqual([
      "结论：**9.9 更大**。",
      "我评估了一下——不值得保存",
    ]);
    expect(replies[0]?.kind === "message" && replies[0].meta).toMatchObject({
      inputTokens: 400,
      outputTokens: 520,
      cacheReadTokens: 11200,
      contextTokens: 11600,
      contextWindow: 200_000,
      thinkingLevel: "high",
      costUsd: 0.021,
    });
    expect(replies[1]?.kind === "message" && replies[1].meta).toMatchObject({
      inputTokens: 300,
      outputTokens: 180,
      cacheReadTokens: 11800,
      contextTokens: 12100,
      contextWindow: 200_000,
    });
  });

  it("a reply after a tool loop carries the loop's calls too", () => {
    const loopCall: ChatMessageRow = {
      ...callRow,
      usage: { input: 1000, output: 60, cacheRead: 0, cacheWrite: 0, totalTokens: 1060 },
    };
    const replyWithMeta: ChatMessageRow = {
      ...finalRow,
      provider: "zai",
      usage: { input: 400, output: 520, cacheRead: 0, cacheWrite: 0, totalTokens: 920 },
    };
    const entries = buildWorkTimeline({
      rows: [userRow, loopCall, resultRow, replyWithMeta],
      runs: [],
      finals: {},
      replyMeta: true,
    });
    const replyEntry = entries.at(-1);
    // The context is the last call's prompt (input + cacheRead + cacheWrite = 400), not the sum.
    expect(replyEntry?.kind === "message" && replyEntry.meta).toMatchObject({
      inputTokens: 1400,
      outputTokens: 580,
      contextTokens: 400,
    });
  });

  it("a reply whose rows say nothing carries no metadata, footer included", () => {
    const entries = buildWorkTimeline({
      rows: [userRow, finalRow],
      runs: [],
      finals: {},
      replyMeta: true,
    });
    const replyEntry = entries.at(-1);
    expect(replyEntry?.kind === "message" && replyEntry.meta).toBeUndefined();
  });

  // A run the gateway started on its own — an evolution signal, an hour after the turn it
  // follows — renders no bubble, but it still ends the turn before it: that turn's reply stays
  // a reply in its own right (its block, its time, its spend), and the evaluation after it is
  // a turn of its own. (Browser, 2026-12-25: joined into one turn, the first reply was folded
  // into the block after a reload and shown with no metadata while live, and the evaluation
  // wore the hour in between as its ⏱.) The row is the one the engine really wrote.
  const signalTurn: ChatMessageRow = engineRow(ENGINE_EVOLUTION_SIGNAL_TURN, "hb9", 3_600_000);
  const firstReply: ChatMessageRow = {
    ...finalRow,
    content: text("第一次运行的回复"),
    timestamp: 1048,
    messageId: "a2",
    usage: { input: 400, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 420 },
  };
  const secondCall: ChatMessageRow = {
    ...callRow,
    content: [{ type: "toolCall", id: "call_2", name: "read", arguments: { path: "README.md" } }],
    timestamp: 3_600_100,
    messageId: "a7",
    usage: { input: 700, output: 25, cacheRead: 0, cacheWrite: 0, totalTokens: 725 },
  };
  const secondResult: ChatMessageRow = {
    ...resultRow,
    content: text("# README"),
    timestamp: 3_600_120,
    toolCallId: "call_2",
    messageId: "t2",
  };
  const evaluationReply: ChatMessageRow = {
    role: "assistant",
    content: text("评估：不值得保存为技能"),
    stopReason: "stop",
    timestamp: 3_600_900,
    messageId: "a9",
    durationMs: 4100,
    usage: { input: 800, output: 26, cacheRead: 0, cacheWrite: 0, totalTokens: 826 },
  };
  const acrossSignal = [
    userRow,
    callRow,
    resultRow,
    firstReply,
    signalTurn,
    secondCall,
    secondResult,
    evaluationReply,
  ];

  it("a hidden turn splits the timeline after a reload: each side keeps its block, its reply and its spend", () => {
    const entries = buildWorkTimeline({
      rows: acrossSignal,
      runs: [],
      finals: {},
      replyMeta: true,
    });
    expect(entries.map((entry) => entry.kind)).toEqual([
      "message",
      "activity",
      "message",
      "activity",
      "message",
    ]);
    expect(entries[0]).toMatchObject({ role: "user" });
    expect(
      entries[1]?.kind === "activity" && entries[1].block?.parts.map((part) => part.kind),
    ).toEqual(["thinking", "tool"]);
    expect(entries[2]).toMatchObject({ role: "assistant", text: "第一次运行的回复" });
    expect(entries[2]?.kind === "message" && entries[2].meta).toMatchObject({
      inputTokens: 400,
      outputTokens: 20,
    });
    expect(
      entries[3]?.kind === "activity" && entries[3].block?.parts.map((part) => part.kind),
    ).toEqual(["thinking", "tool"]);
    expect(entries[4]).toMatchObject({ role: "assistant", text: "评估：不值得保存为技能" });
    // The evaluation's spend is its own tool loop and its own call — not the turn's before it.
    expect(entries[4]?.kind === "message" && entries[4].meta).toMatchObject({
      inputTokens: 1500,
      outputTokens: 51,
    });
  });

  it("the same after a reload, where the gateway has blanked the hidden turn's words", () => {
    // chat.history keeps the row's place with its words gone; the work timeline reads the
    // boundary off the empty user row (browser 2026-12-25: with the row REMOVED the two turns
    // merged, the first reply was swallowed by the block and lost its spend, and the
    // evaluation wore the hour in between as its ⏱).
    const blankedSignal: ChatMessageRow = {
      role: "user",
      content: [{ type: "text", text: "" }],
      timestamp: 3_600_000,
      messageId: "hb9",
    };
    const entries = buildWorkTimeline({
      rows: [
        userRow,
        callRow,
        resultRow,
        firstReply,
        blankedSignal,
        secondCall,
        secondResult,
        evaluationReply,
      ],
      runs: [],
      finals: {},
      replyMeta: true,
    });
    expect(entries.map((entry) => entry.kind)).toEqual([
      "message",
      "activity",
      "message",
      "activity",
      "message",
    ]);
    expect(entries[2]).toMatchObject({ role: "assistant", text: "第一次运行的回复" });
    expect(entries[2]?.kind === "message" && entries[2].meta).toMatchObject({
      inputTokens: 400,
      outputTokens: 20,
    });
    expect(entries[4]).toMatchObject({ role: "assistant", text: "评估：不值得保存为技能" });
    expect(entries[4]?.kind === "message" && entries[4].meta).toMatchObject({
      inputTokens: 1500,
      outputTokens: 51,
    });
    // And the list itself shows no bubble for the blanked row.
    const messages = entries.filter((entry) => entry.kind === "message");
    expect(messages.map((entry) => (entry.kind === "message" ? entry.role : ""))).toEqual([
      "user",
      "assistant",
      "assistant",
    ]);
  });

  it("the same while the page watches: each run's block lands in the turn it ran in", () => {
    const first = running({ runId: "r1", startedAt: 1010, state: "done", endedAt: 3350 });
    const second = running({
      runId: "r2",
      startedAt: 3_600_050,
      state: "done",
      endedAt: 3_607_000,
    });
    const entries = buildWorkTimeline({
      rows: acrossSignal,
      runs: [first, second],
      finals: {
        r1: {
          sessionKey: "agent:main:main",
          runId: "r1",
          text: "第一次运行的回复",
          at: 3350,
          failed: false,
        },
        r2: {
          sessionKey: "agent:main:main",
          runId: "r2",
          text: "评估：不值得保存为技能",
          at: 3_607_000,
          failed: false,
        },
      },
      replyMeta: true,
    });
    expect(entries.map((entry) => entry.kind)).toEqual([
      "message",
      "activity",
      "message",
      "activity",
      "message",
    ]);
    expect(entries[1]).toMatchObject({ kind: "activity", runId: "r1" });
    expect(entries[2]).toMatchObject({
      kind: "message",
      role: "assistant",
      text: "第一次运行的回复",
    });
    expect(entries[2]?.kind === "message" && entries[2].meta).toMatchObject({ inputTokens: 400 });
    expect(entries[3]).toMatchObject({ kind: "activity", runId: "r2" });
    expect(entries[4]).toMatchObject({
      kind: "message",
      role: "assistant",
      text: "评估：不值得保存为技能",
    });
    expect(entries[4]?.kind === "message" && entries[4].meta).toMatchObject({
      inputTokens: 1500,
    });
  });

  it("a reply that only answers after a hidden turn wears its own time, not the hour in between", () => {
    const plainReply: ChatMessageRow = {
      ...finalRow,
      content: text("结论。"),
      timestamp: 2000,
      messageId: "b1",
      durationMs: 8200,
    };
    const evaluationOnly: ChatMessageRow = {
      role: "assistant",
      content: text("评估：不值得保存"),
      stopReason: "stop",
      timestamp: 3_602_000,
      messageId: "b2",
      durationMs: 1500,
    };
    const entries = buildWorkTimeline({
      rows: [userRow, plainReply, signalTurn, evaluationOnly],
      runs: [],
      finals: {},
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "message", "message"]);
    expect(entries[1]).toMatchObject({ role: "assistant", text: "结论。", durationMs: 8200 });
    expect(entries[2]).toMatchObject({ role: "assistant", text: "评估：不值得保存" });
    expect(entries[2]?.kind === "message" && entries[2].durationMs).toBe(1500);
  });

  it("a hidden turn and its reply do not bring a retry back: the bot spoke last", () => {
    expect(retryTextOf([userRow, firstReply, signalTurn])).toBeNull();
    expect(retryTextOf(acrossSignal)).toBeNull();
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

  it("a plain answer is a reply from its final on: no block shows before the row lands", () => {
    // The `chat final` frame first, the gateway's row seconds later (the transcript's mirror
    // takes its time). The reply used to stand under a 「处理 · N 秒」 line for those seconds
    // and move when the row came (found 2026-12-26, once streamed frames stopped landing as
    // rows of their own).
    const done = running({ state: "done", startedAt: 1000, endedAt: 42_000 });
    const final = {
      sessionKey: "agent:main:main",
      runId: "r1",
      text: "你好！有什么可以帮你？",
      at: 41_900,
      failed: false,
    };
    const waiting = buildWorkTimeline({ rows: [userRow], runs: [done], finals: { r1: final } });
    expect(waiting.map((entry) => entry.kind)).toEqual(["message", "message"]);
    expect(waiting[1]).toMatchObject({
      role: "assistant",
      text: "你好！有什么可以帮你？",
      durationMs: 41_000,
    });
    // The row lands: it is the reply, in the same place.
    const plain: ChatMessageRow = {
      ...finalRow,
      content: text("你好！有什么可以帮你？"),
      messageId: "a9",
    };
    const landed = buildWorkTimeline({
      rows: [userRow, plain],
      runs: [done],
      finals: { r1: final },
    });
    expect(landed.map((entry) => entry.kind)).toEqual(["message", "message"]);
    expect(landed[1]).toMatchObject({
      role: "assistant",
      text: "你好！有什么可以帮你？",
    });
  });

  it("a run that spoke before its tool call says the reply once", () => {
    // The gateway streams one text for the whole run — the words before the tool call and the
    // reply after it, glued with nothing between — while the transcript keeps the reply as its
    // own row. The glued text never matched that row: the reply stood under the block AND as
    // the row's message, and its bubble opened with the words the block already shows
    // (found 2026-12-26).
    const said: ChatMessageRow = {
      role: "assistant",
      content: [
        { type: "text", text: "我先看一下**配置文件**，再告诉你结论。" },
        { type: "toolCall", id: "call_1", name: "read", arguments: { path: "kaijibot.json" } },
      ],
      stopReason: "toolUse",
      timestamp: 1016,
      durationMs: 2290,
      provider: "zai",
      messageId: "a0",
    };
    const replyText = "看完了。\n\n**结论**：配置没问题。";
    const reply: ChatMessageRow = { ...finalRow, content: text(replyText) };
    const glued = `我先看一下**配置文件**，再告诉你结论。${replyText}`;
    const done = running({ state: "done", startedAt: 1010, endedAt: 1050 });
    const final = {
      sessionKey: "agent:main:main",
      runId: "r1",
      text: glued,
      at: 1049,
      failed: false,
    };

    // The final landed, the row has not: the reply shows under the block — without the words
    // the block already says.
    const waiting = buildWorkTimeline({
      rows: [userRow, said, resultRow],
      runs: [done],
      finals: { r1: final },
    });
    expect(waiting.map((entry) => entry.kind)).toEqual(["message", "activity"]);
    expect(waiting[1]).toMatchObject({ kind: "activity", final: replyText });
    expect(waiting[1]?.kind === "activity" && waiting[1].block?.parts.map((p) => p.kind)).toEqual([
      "thinking",
      "text",
      "tool",
    ]);
    // The row lands: it is the reply, said once, after the block.
    const landed = buildWorkTimeline({
      rows: [userRow, said, resultRow, reply],
      runs: [done],
      finals: { r1: final },
    });
    expect(landed.map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
    expect(landed[1]).toMatchObject({ kind: "activity", final: null });
    expect(landed[2]).toMatchObject({ kind: "message", role: "assistant", text: replyText });
    expect(
      landed.filter((entry) => entry.kind === "message" && entry.role === "assistant"),
    ).toHaveLength(1);
  });

  it("a run the page joined mid-stream lands in the turn it is answering", () => {
    // Opened — or reloaded — while the reply was streaming: the run is known from its first
    // words (state/stores.ts), so its final has a block of its own and the turn keeps one block.
    const joined = running({ runId: "r9", startedAt: 1030 });
    const entries = buildWorkTimeline({
      rows: [userRow, callRow, resultRow],
      runs: [joined],
      finals: {
        r9: {
          sessionKey: "agent:main:main",
          runId: "r9",
          text: "第一行标题是：**# AGENTS.md - Your Workspace**",
          at: 1049,
          failed: false,
        },
      },
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity"]);
    expect(entries[1]).toMatchObject({
      kind: "activity",
      runId: "r9",
      final: "第一行标题是：**# AGENTS.md - Your Workspace**",
    });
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

  it("a run on the list before the gateway's row of the words landed: the words stay in front of its block", () => {
    // A context recovery announces the turn before the engine writes the user's message to the
    // session (the lab, 2026-12-28, the first turn of a new session): the run came on the list
    // and the words left the page for the length of the recovery — the block stood alone.
    const entries = buildWorkTimeline({
      rows: [],
      runs: [running({ runId: "r9", startedAt: 6000 })],
      finals: {},
      sessionKey: "agent:main:main",
      pendingTurn: sent(),
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity"]);
    expect(entries[0]).toMatchObject({
      role: "user",
      pending: true,
      text: "请读取工作区根目录下的 AGENTS.md",
    });
    expect(entries[1]).toMatchObject({ runId: "r9" });
  });

  it("…and never twice: a row that already reads the same is the words", () => {
    // The store marks the echo by arrival; a row that landed without the mark must not stand
    // beside its own copy.
    const entries = buildWorkTimeline({
      rows: [userRow],
      runs: [running({ runId: "r9", startedAt: 6000 })],
      finals: {},
      sessionKey: "agent:main:main",
      pendingTurn: sent(),
    });
    const words = entries.filter((entry) => entry.kind === "message" && entry.role === "user");
    expect(words).toHaveLength(1);
    expect(words[0]).not.toHaveProperty("pending"); // the transcript's row, not the optimistic copy
  });

  it("a turn that only answered and ended, its words not echoed yet: no stand-in says 「等待开始」", () => {
    // The gateway broadcasts a run's end and emits its final right after it (server-chat.ts). In
    // the moment between the two the send is still pending and its row may not have landed; a
    // turn that only answered leaves no block once it ended, and the optimistic block came back
    // for that moment, reading 「等待开始」 over a finished turn (found 2026-12-26).
    const ended = running({ runId: "r9", state: "done", startedAt: 6000, endedAt: 9000 });
    const between = buildWorkTimeline({
      rows: [finalRow],
      runs: [ended],
      finals: {},
      sessionKey: "agent:main:main",
      pendingTurn: sent(),
    });
    expect(between.filter((entry) => entry.kind === "activity")).toEqual([]);
    // The send's own words stand until the gateway's row of them lands.
    expect(between.at(-1)).toMatchObject({
      kind: "message",
      role: "user",
      pending: true,
      text: "请读取工作区根目录下的 AGENTS.md",
    });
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

// 重新生成 (chat-parity C1, 2026-12-28): the last reply offers to ask again — the user's words
// of the turn it answered go out once more, and the reply that was stays on the page. A retry's
// rule (nothing said after the user's words) could never offer it: the reply IS what was said.
describe("the words a regenerate re-sends", () => {
  const ask = "请读取工作区根目录下的 AGENTS.md";
  // The stored turn, at the head of its own turn's rows (the fixture's own time is later).
  const stored: ChatMessageRow = { ...storedTurn, timestamp: 1000 };

  it("are the words of the turn the last reply answered — read as words, not as the stored turn", () => {
    expect(regenerateTextOf([userRow, callRow, resultRow, finalRow])).toBe(ask);
    expect(regenerateTextOf([stored, callRow, resultRow, finalRow])).toBe(ask);
  });

  it("are offered only while that reply is the last thing on the timeline", () => {
    const nextTurn: ChatMessageRow = { ...storedTurn, messageId: "u3", timestamp: 3000 };
    expect(regenerateTextOf([stored, finalRow, nextTurn])).toBeNull();
    // The turn answered in its turn: asked again, it is that turn's words.
    const secondReply: ChatMessageRow = { ...finalRow, messageId: "a3", timestamp: 3100 };
    expect(regenerateTextOf([stored, finalRow, nextTurn, secondReply])).toBe(ask);
  });

  it("are not offered when the last turn left no reply to ask again for", () => {
    const refused: ChatMessageRow = { ...finalRow, content: [], stopReason: "error" };
    expect(regenerateTextOf([stored, refused])).toBeNull();
    expect(regenerateTextOf([userRow, callRow, resultRow])).toBeNull();
    expect(regenerateTextOf([callRow, resultRow])).toBeNull();
  });

  it("are not offered for a turn the gateway wrote itself, nor for no rows", () => {
    expect(regenerateTextOf([callRow, resultRow, finalRow])).toBeNull();
    expect(regenerateTextOf([])).toBeNull();
  });
});

// 编辑 (chat-parity C2, 2026-12-28): the last message the user sent offers to go back into the
// box. What is sent after that is a new turn; the old words stay — a rewind would rewrite what is
// stored. Unlike a regenerate, the words are offered whether or not they were answered: a turn
// that got no reply is the one most worth correcting.
describe("the words an edit fills the box with", () => {
  const ask = "请读取工作区根目录下的 AGENTS.md";
  const stored: ChatMessageRow = { ...storedTurn, timestamp: 1000 };

  it("are the words of the last turn the user sent — answered or not", () => {
    expect(editTextOf([stored, callRow, resultRow, finalRow])).toBe(ask);
    expect(editTextOf([stored])).toBe(ask);
    // The latest turn's, not the first's.
    const nextTurn: ChatMessageRow = {
      ...storedTurn,
      content: "再读一遍 README",
      messageId: "u3",
      timestamp: 3000,
    };
    expect(editTextOf([stored, finalRow, nextTurn])).toBe("再读一遍 README");
  });

  it("are not offered for no user words at all", () => {
    expect(editTextOf([callRow, resultRow, finalRow])).toBeNull();
    expect(editTextOf([])).toBeNull();
  });
});

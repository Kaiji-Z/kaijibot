import { describe, expect, it } from "vitest";
import type { ChatMessageRow } from "../rpc/chat.ts";
import {
  afterRemarks,
  buildTimeline,
  collapseAssistantRows,
  conversationUserRow,
  hideStreamSnapshots,
  isFinalMirror,
  isGatewayNoteText,
  isInjectedFailureRow,
  isInternalContextText,
  isSyntheticTurn,
  mergeMessageRow,
  stripAssistantTurn,
  stripGatewayEnvelope,
  stripPreview,
  stripRowText,
  stripUserTurn,
  textOfContent,
  viewWhileStreaming,
} from "./timeline.ts";
import type { RunView } from "./types.ts";

// Spec 5.6: `session.message` dedupes by messageId and replaces in place; the timeline merges
// rows and runs in time order with the activity block before its assistant row.

const row = (over: Partial<ChatMessageRow> = {}): ChatMessageRow => ({
  role: "user",
  content: "你好",
  timestamp: 100,
  ...over,
});

const run = (runId: string, startedAt: number): RunView => ({
  runId,
  sessionKey: "agent:main:main",
  startedAt,
  state: "done",
  steps: [],
  children: [],
});

// A user's turn as the transcript stores it for the model (session file 2026-11-28): the
// envelope, the per-turn context, then the stamped words.
const STORED_TURN = [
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
  "[Thu 2026-12-24 20:22 GMT+8] 你的系统环境适合你工作吗",
].join("\n");

// Two rows the engine really wrote, verbatim off a temporary gateway's transcript on
// 2026-12-25 — a cron reminder turn and the evolution-signal turn of a 3-tool-call turn —
// with the shape the transcript keeps them in: one text block, not a string. The mode
// section sits ahead of the prompt, and the evolution prompt came out in English.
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
const engineRow = (text: string, messageId: string, timestamp: number): ChatMessageRow => ({
  role: "user",
  content: [{ type: "text", text }],
  messageId,
  timestamp,
});

describe("mergeMessageRow", () => {
  it("merges by messageId and replaces in place; rows without an id merge by role+time", () => {
    let rows = [row({ messageId: "m1" })];
    rows = mergeMessageRow(rows, row({ messageId: "m1", content: "改过的" }));
    expect(rows).toHaveLength(1);
    expect(textOfContent(rows[0]?.content)).toBe("改过的");
    rows = mergeMessageRow(rows, row({ messageId: "m2", timestamp: 200 }));
    expect(rows).toHaveLength(2);
    // No ids at all: same role and timestamp is the same row.
    let plain = [row()];
    plain = mergeMessageRow(plain, row({ content: "替换" }));
    expect(plain).toHaveLength(1);
    expect(textOfContent(plain[0]?.content)).toBe("替换");
  });
});

describe("buildTimeline", () => {
  const assistant = (
    text: string,
    timestamp: number,
    messageId: string,
    over: { runId?: string; stopReason?: string } = {},
  ): ChatMessageRow =>
    row({
      role: "assistant",
      content: text,
      timestamp,
      messageId,
      provider: "zai",
      ...over,
    });
  const finalOf = (runId: string, text: string) => ({
    sessionKey: "agent:main:main",
    runId,
    text,
    at: 400,
    failed: false,
  });
  const kinds = (entries: ReturnType<typeof buildTimeline>) => entries.map((e) => e.kind);
  const blockAt = (entries: ReturnType<typeof buildTimeline>, index: number) => {
    const block = entries[index];
    if (block?.kind !== "activity") {
      throw new Error("expected an activity block");
    }
    return block;
  };

  it("orders rows and runs in time order; each run's block precedes its assistant row", () => {
    const entries = buildTimeline({
      rows: [row({ timestamp: 100, messageId: "u1" }), assistant("回答", 400, "a1")],
      runs: [run("r1", 200)],
      finals: { r1: finalOf("r1", "回答") },
    });
    expect(kinds(entries)).toEqual(["message", "activity", "message"]);
    const block = blockAt(entries, 1);
    expect(block.runId).toBe("r1");
    // The persisted row IS the reply. The block used to carry the same text beside it, and the
    // operator saw one answer twice (2026-12-21): the final belongs to the block only while
    // no row renders it.
    expect(block.final).toBeNull();
  });

  it("a final shows on its own block until the persisted mirror lands — then exactly once", () => {
    // The `chat final` frame first, the row seconds later: no gap, no duplicate.
    const before = buildTimeline({
      rows: [row({ timestamp: 100, messageId: "u1" })],
      runs: [run("r1", 200)],
      finals: { r1: finalOf("r1", "回答") },
    });
    expect(kinds(before)).toEqual(["message", "activity"]);
    expect(blockAt(before, 1).final).toBe("回答");
    // Intermediate saves of the streaming message are rows too: hidden beside the pending final.
    const snapshot = buildTimeline({
      rows: [row({ timestamp: 100, messageId: "u1" }), assistant("回", 300, "s1")],
      runs: [run("r1", 200)],
      finals: { r1: finalOf("r1", "回答") },
    });
    expect(kinds(snapshot)).toEqual(["message", "activity"]);
    expect(blockAt(snapshot, 1).final).toBe("回答");
    // Whitespace aside, the row is the mirror.
    const mirror = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1" }),
        assistant("回", 300, "s1"),
        assistant(" 回答\n", 400, "a1"),
      ],
      runs: [run("r1", 200)],
      finals: { r1: finalOf("r1", "回答") },
    });
    expect(kinds(mirror)).toEqual(["message", "activity", "message"]);
    expect(blockAt(mirror, 1).final).toBeNull();
    expect(mirror[2]).toMatchObject({ kind: "message", role: "assistant", text: " 回答\n" });
  });

  it("a live mirror that opens with a reply tag is the reply — shown once, without the tag", () => {
    // The transcript stores a turn raw, with the `[[reply_to_current]]` the system prompt asks
    // the model to open its reply with; the delivered final and `chat.history` come without it.
    // The live `session.message` mirror kept its tag (a phone, 2026-12-27): it matched no final,
    // so the block showed the reply and the row said it again, its copy opening with the tag.
    const reply = "对，而且更准确地说：IP 和端口都不需要你提供。";
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1" }),
        assistant("[[reply_to_current]]对，", 300, "s1"),
        assistant(`[[reply_to_current]]${reply}`, 400, "a1"),
      ],
      runs: [run("r1", 200)],
      finals: { r1: finalOf("r1", reply) },
    });
    expect(kinds(entries)).toEqual(["message", "activity", "message"]);
    expect(blockAt(entries, 1).final).toBeNull();
    expect(entries[2]).toMatchObject({ kind: "message", role: "assistant", text: reply });
  });

  it("a final and the row that names its run pair by that id, whatever their words", () => {
    // The `session.message` mirror names the run that wrote it (`runId`; gateway, 2026-12-27).
    // Before the id the two were paired by words alone, and a final whose words came through
    // differently from its row stood beside it: a phone showed one answer twice, its second copy
    // with `**` as `*` and a code fence as one backtick. Same run, same reply — the row says it
    // once.
    const stored = "查到了。**周六**适合出门。\n\n```ts\nconst a = 1;\n```";
    const streamed = "查到了。*周六*适合出门。\n\n`ts\nconst a = 1;\n`";
    const rows = [
      row({ timestamp: 100, messageId: "u1" }),
      assistant("我先查一下", 250, "a0", { runId: "r1", stopReason: "toolUse" }),
      assistant(stored, 400, "a1", { runId: "r1" }),
    ];
    const runs = [run("r1", 200)];
    const finals = { r1: finalOf("r1", `我先查一下${streamed}`) };
    // The final first, the row still on its way: the block shows it.
    const before = buildTimeline({ rows: [rows[0]!], runs, finals });
    expect(kinds(before)).toEqual(["message", "activity"]);
    expect(blockAt(before, 1).final).toBe(`我先查一下${streamed}`);
    // The run's rows land: the reply's row stands for the final, the remark stays its own message.
    const entries = buildTimeline({ rows, runs, finals });
    expect(kinds(entries)).toEqual(["message", "activity", "message", "message"]);
    expect(blockAt(entries, 1).final).toBeNull();
    expect(
      entries.filter((e) => e.kind === "message").map((e) => (e.kind === "message" ? e.text : "")),
    ).toEqual(["你好", "我先查一下", stored]);
  });

  it("a row that names another run is never this run's mirror, words or no", () => {
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1" }),
        // Another run wrote this one in the same window; the words differ from the final.
        assistant("别的话", 300, "x1", { runId: "r9" }),
        assistant("查到了", 400, "a1", { runId: "r1" }),
      ],
      runs: [run("r1", 200)],
      finals: { r1: finalOf("r1", "查到了") },
    });
    expect(
      entries.filter((e) => e.kind === "message").map((e) => (e.kind === "message" ? e.text : "")),
    ).toEqual(["你好", "别的话", "查到了"]);
    expect(blockAt(entries, 1).final).toBeNull();
  });

  it("what the run said before a tool call stays its own message once the reply's row lands", () => {
    // The stream glues the remark and the reply into one text, so the remark is a strict prefix
    // of the final. Once the reply's row landed the block showed no final, and the remark —
    // taken for an older save of the reply — was gone until a reload (probe 2026-12-27: the
    // user's turn, an empty block, the reply). A call a tool followed is a message of its own.
    const remark = "我先查一下。";
    const reply = "查到了。";
    const runs = [run("r1", 200)];
    const finals = { r1: finalOf("r1", `${remark}${reply}`) };
    const user = row({ timestamp: 100, messageId: "u1" });
    const saidBefore = assistant(remark, 250, "a0", { stopReason: "toolUse" });
    const pending = buildTimeline({ rows: [user, saidBefore], runs, finals });
    // No reply row yet: the remark's words sit at the head of the block's final.
    expect(kinds(pending)).toEqual(["message", "activity"]);
    expect(blockAt(pending, 1).final).toBe(`${remark}${reply}`);
    const landed = buildTimeline({
      rows: [user, saidBefore, assistant(reply, 400, "a1", { stopReason: "stop" })],
      runs,
      finals,
    });
    expect(kinds(landed)).toEqual(["message", "activity", "message", "message"]);
    expect(
      landed.filter((e) => e.kind === "message").map((e) => (e.kind === "message" ? e.text : "")),
    ).toEqual(["你好", remark, reply]);
    expect(blockAt(landed, 1).final).toBeNull();
    // An older save of the reply (no tool call followed it) is still no message of its own.
    const saved = buildTimeline({
      rows: [user, assistant("查", 300, "s1"), assistant(reply, 400, "a1", { stopReason: "stop" })],
      runs,
      finals,
    });
    expect(
      saved.filter((e) => e.kind === "message").map((e) => (e.kind === "message" ? e.text : "")),
    ).toEqual(["你好", reply]);
  });

  it("one run's final never lands on another run's block", () => {
    // Keyed by session, every block of the session showed the latest reply.
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1" }),
        assistant("回答一", 400, "a1"),
        row({ timestamp: 500, messageId: "u2" }),
      ],
      runs: [run("r1", 200), run("r2", 600)],
      finals: { r1: finalOf("r1", "回答一"), r2: finalOf("r2", "回答二") },
    });
    expect(kinds(entries)).toEqual(["message", "activity", "message", "message", "activity"]);
    expect(blockAt(entries, 1).final).toBeNull();
    expect(blockAt(entries, 4).final).toBe("回答二");
  });

  it("the reply a run wrote before a tool call stays its own message beside the final", () => {
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1" }),
        assistant("我先查一下", 250, "a0"),
        assistant("查到了", 400, "a1"),
      ],
      runs: [run("r1", 200)],
      finals: { r1: finalOf("r1", "查到了") },
    });
    expect(
      entries.filter((e) => e.kind === "message").map((e) => (e.kind === "message" ? e.text : "")),
    ).toEqual(["你好", "我先查一下", "查到了"]);
    expect(kinds(entries)).toEqual(["message", "activity", "message", "message"]);
    expect(blockAt(entries, 1).final).toBeNull();
  });

  it("turns the gateway wrote for the model, and tools' results, never render; the user's own words stay", () => {
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1" }),
        row({
          timestamp: 200,
          messageId: "ctx1",
          content:
            "[Mon 2026-12-21 13:30 GMT+8] [Subagent Context] You are running as a subagent (depth 1/1).",
        }),
        row({
          timestamp: 300,
          messageId: "ctx2",
          content:
            "[Mon 2026-12-21 13:30 GMT+8] <<<BEGIN_KAIJIBOT_INTERNAL_CONTEXT>>>\nKaijiBot runtime context (internal):",
        }),
        row({ timestamp: 350, messageId: "ctx3", content: "[Evolution Signal] 刚完成的任务" }),
        assistant("NO_REPLY", 400, "a0"),
        // A tool's result row is not something the bot said (it rendered as bot speech).
        row({
          role: "toolResult",
          timestamp: 410,
          messageId: "t1",
          content: [{ type: "text", text: '{"requester":"main","allowAny":false}' }],
        }),
        row({ timestamp: 500, messageId: "u2", content: "再来一次" }),
      ],
      runs: [],
      finals: {},
    });
    expect(entries.map((e) => (e.kind === "message" ? e.text : ""))).toEqual(["你好", "再来一次"]);
    expect(isInternalContextText("<<<BEGIN_KAIJIBOT_INTERNAL_CONTEXT>>>")).toBe(true);
    expect(isInternalContextText("  [Subagent Context] x")).toBe(true);
    expect(isInternalContextText("[Subagent Context] is a phrase I typed")).toBe(true);
    expect(isInternalContextText("普通的一句话")).toBe(false);
  });

  it("the follow-up after an async command and a handoff's origin note are records, not conversation", () => {
    // Live 2026-12-21, the operator's own history: three user bubbles reading 「An async command
    // the user already approved has…」 (the gateway's prompt to the model, bash-tools.exec-
    // approval-followup.ts) and an assistant bubble 「[handoff] 已转交给「writer」：…」 right
    // under the reply it had handed over.
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1", content: "跑一个后台命令" }),
        row({
          timestamp: 200,
          messageId: "ctx1",
          content:
            "An async command the user already approved has completed.\n\nExact completion details:\nexit 0",
        }),
        assistant("命令跑完了", 300, "a1"),
        row({
          timestamp: 400,
          messageId: "ctx2",
          content: "An async command did not run.\nDo not run the command again.",
        }),
        assistant("命令没有运行", 500, "a2"),
        row({ timestamp: 600, messageId: "u2", content: "只回复：收到" }),
        // Stored as `[label]\n\n<note>` (chat-transcript-inject.ts).
        assistant("[handoff]\n\n已转交给「writer」：只回复：收到", 700, "a3"),
        row({ timestamp: 800, messageId: "u3", content: "谢谢" }),
        // What the bot itself writes is a reply, even when it reads like the note's body.
        assistant("已转交给「writer」了，它说收到", 900, "a4"),
      ],
      runs: [],
      finals: {},
    });
    expect(entries.map((e) => (e.kind === "message" ? [e.role, e.text] : ""))).toEqual([
      ["user", "跑一个后台命令"],
      ["assistant", "命令跑完了"],
      ["assistant", "命令没有运行"],
      ["user", "只回复：收到"],
      ["user", "谢谢"],
      ["assistant", "已转交给「writer」了，它说收到"],
    ]);
    expect(isGatewayNoteText("[handoff]\n\n已转交给「writer」：x")).toBe(true);
    expect(isGatewayNoteText('[handoff] Handed over to "writer": x')).toBe(true);
    // The receiver side's marker line is a user turn with its own card, not a note.
    expect(isGatewayNoteText('[Handoff] from bot "main" …')).toBe(false);
    expect(isGatewayNoteText("已转交给「writer」：x")).toBe(false);
    expect(isSyntheticTurn("assistant", " NO_REPLY ")).toBe(true);
    expect(isSyntheticTurn("user", "[Evolution Signal] x")).toBe(true);
    expect(isSyntheticTurn("user", "An async command did not run.")).toBe(true);
    expect(isSyntheticTurn("assistant", "在的")).toBe(false);
    expect(isSyntheticTurn("user", "在吗")).toBe(false);
    expect(isSyntheticTurn("toolResult", "{}")).toBe(true);
  });

  it("a stored heartbeat turn hides wherever it arrives; the bot's evaluation reply stays", () => {
    // Live shape (heartbeat-runner → drainFormattedSystemEvents + prependEvents +
    // appendCronStyleCurrentTimeLine): the events block leads, the run's prompt follows,
    // the time line ends it. chat.history drops the row on reload, but the live
    // session.message mirror arrives verbatim — the timeline judges the row itself.
    const heartbeatTurn = [
      "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] 刚完成的任务涉及 5 次工具调用",
      "System:",
      "System: 请根据对话上下文自主判断",
      "",
      "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。",
      "Current time: 2026/07/03 19:50 (Asia/Shanghai)",
    ].join("\n");
    // Queued events that rode in front of a real user's words.
    const mixedTurn = "System: [2026-07-03 19:51 GMT+8] exec finished: pnpm build\n\n混合一行试试";
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1", content: "跑一个复杂任务" }),
        { role: "assistant", content: "做完了", timestamp: 200, messageId: "a1" },
        row({ timestamp: 300, messageId: "ctx1", content: heartbeatTurn }),
        {
          role: "assistant",
          content: "我评估了一下——不值得保存",
          timestamp: 400,
          messageId: "a2",
        },
        row({ timestamp: 500, messageId: "u2", content: mixedTurn }),
        { role: "assistant", content: "好的", timestamp: 600, messageId: "a3" },
      ],
      runs: [],
      finals: {},
    });
    expect(entries.map((e) => (e.kind === "message" ? [e.role, e.text] : ""))).toEqual([
      ["user", "跑一个复杂任务"],
      ["assistant", "做完了"],
      // The evaluation reply folds into the previous user turn — its bubble stays.
      ["assistant", "我评估了一下——不值得保存"],
      ["user", "混合一行试试"],
      ["assistant", "好的"],
    ]);
    expect(isSyntheticTurn("user", heartbeatTurn)).toBe(true);
    expect(isSyntheticTurn("user", "混合一行试试")).toBe(false);
  });

  it("the rows the engine really wrote render nothing, and the replies after them stay", () => {
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1", content: "跑一个复杂任务" }),
        { role: "assistant", content: "做完了", timestamp: 200, messageId: "a1" },
        engineRow(ENGINE_EVOLUTION_SIGNAL_TURN, "evo1", 300),
        { role: "assistant", content: "评估：不值得保存", timestamp: 400, messageId: "a2" },
        engineRow(ENGINE_CRON_REMINDER_TURN, "cron1", 500),
        { role: "assistant", content: "提醒已处理", timestamp: 600, messageId: "a3" },
      ],
      runs: [],
      finals: {},
    });
    expect(entries.map((e) => (e.kind === "message" ? [e.role, e.text] : ""))).toEqual([
      ["user", "跑一个复杂任务"],
      ["assistant", "做完了"],
      ["assistant", "评估：不值得保存"],
      ["assistant", "提醒已处理"],
    ]);
    for (const stored of [ENGINE_EVOLUTION_SIGNAL_TURN, ENGINE_CRON_REMINDER_TURN]) {
      expect(conversationUserRow(engineRow(stored, "x", 1)), stored).toBeNull();
      expect(isSyntheticTurn("user", stored), stored).toBe(true);
    }
  });

  it("a stored turn in its real order — events, envelope, per-turn context, stamp, words — reads as the words", () => {
    // The events stand in front of the WHOLE stored turn. The envelope stripper anchors at
    // the start of a text, which the events occupy: applied before the split it took nothing
    // off, and the bubble showed the raw `Sender (untrusted metadata)` block (review
    // 2026-12-25).
    const events = "System: [2026-07-03 19:51 GMT+8] exec finished: pnpm build\nSystem: exit 0";
    const mixedStored = [events, "", STORED_TURN].join("\n");
    const runStored = [
      events,
      "",
      STORED_TURN.slice(0, STORED_TURN.lastIndexOf("\n[Thu")),
      "",
      "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。",
    ].join("\n");

    const mixedRow = row({ timestamp: 500, messageId: "u2", content: mixedStored });
    const rewritten = conversationUserRow(mixedRow);
    expect(rewritten).not.toBeNull();
    expect(rewritten && stripRowText(rewritten)).toBe("你的系统环境适合你工作吗");
    expect(rewritten?.messageId).toBe("u2");
    // The stored row itself is not touched.
    expect(textOfContent(mixedRow.content)).toBe(mixedStored);
    // A run prompt behind the envelope hides the row with or without the appended time line.
    expect(conversationUserRow(row({ content: runStored }))).toBeNull();
    expect(
      conversationUserRow(
        row({ content: `${runStored}\nCurrent time: 2026/07/03 19:52 (Asia/Shanghai)` }),
      ),
    ).toBeNull();

    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1", content: "跑一个后台命令" }),
        { role: "assistant", content: "做完了", timestamp: 200, messageId: "a1" },
        mixedRow,
        row({ timestamp: 600, messageId: "ctx9", content: runStored }),
        { role: "assistant", content: "我评估了一下——不值得保存", timestamp: 700, messageId: "a2" },
      ],
      runs: [],
      finals: {},
    });
    expect(entries.map((e) => (e.kind === "message" ? [e.role, e.text] : ""))).toEqual([
      ["user", "跑一个后台命令"],
      ["assistant", "做完了"],
      ["user", "你的系统环境适合你工作吗"],
      ["assistant", "我评估了一下——不值得保存"],
    ]);
    expect(isSyntheticTurn("user", mixedStored)).toBe(false);
    expect(isSyntheticTurn("user", runStored)).toBe(true);
  });

  it("a turn without an event block is a person's message whatever it says", () => {
    // Review 2026-12-25: the first cut judged every user row by its words and hid these.
    for (const text of [
      "Read HEARTBEAT.md if it exists 这句提示词是什么意思",
      "[Task Step 1/5] 帮我看看这个格式",
      "[2026-12-25 10:00] 开会提醒",
      "第一行\nCurrent time: 2026/12/25 11:00 (Asia/Shanghai)",
      "日志如下：\nSystem: service started\nKernel: ok",
      "System: 帮我重启一下",
    ]) {
      expect(isSyntheticTurn("user", text), text).toBe(false);
      const kept = conversationUserRow(row({ content: text }));
      expect(kept, text).not.toBeNull();
      expect(kept && stripRowText(kept), text).toBe(stripUserTurn(text));
    }
  });

  it("the empty user row the gateway blanks for history renders nothing", () => {
    // chat.history keeps a hidden run's PLACE with its words gone (gateway sanitize); the
    // work timeline reads the boundary off that empty row, the conversation shows no bubble.
    const blank = row({ content: [{ type: "text", text: "" }] });
    expect(conversationUserRow(blank)).toBeNull();
    const entries = buildTimeline({ rows: [blank], runs: [], finals: {} });
    expect(entries.filter((e) => e.kind === "message")).toHaveLength(0);
  });

  it("the re-persisted user mirror is dropped with the run's block and reply in between", () => {
    // Live capture 2026-12-20: the gateway re-saves the sent message with the transcript
    // envelope ~11 s after the run, i.e. AFTER the block and the reply. A look-back of one
    // entry used to miss it and the user's message rendered twice.
    const enveloped = [
      "Sender (untrusted metadata):",
      "```json",
      "{",
      '  "label": "operator",',
      '  "id": "operator"',
      "}",
      "```",
      "",
      "[Sun 2026-12-20 04:25 GMT+8] 运行 shell 命令",
    ].join("\n");
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 1, messageId: "u1", content: "运行 shell 命令" }),
        assistant("好的", 300, "a1"),
        row({ timestamp: 12_000, messageId: "u2", content: enveloped }),
        // A real resend without the envelope is the user speaking again: it stays.
        row({ timestamp: 60_000, messageId: "u3", content: "运行 shell 命令" }),
      ],
      runs: [],
      finals: {},
    });
    expect(entries.map((e) => (e.kind === "message" ? e.text : ""))).toEqual([
      "运行 shell 命令",
      "好的",
      "运行 shell 命令",
    ]);
  });

  // The user's turn after a stop (a steer aborts the run in flight the same way): the reply
  // path writes its abort note ahead of the envelope (temporary gateway, 2026-12-27).
  const ABORT_NOTE =
    "Note: The previous agent run was aborted by the user. Resume carefully or ask for clarification.";
  const enveloped = (
    words: string,
    messageId: string,
    timestamp: number,
    inFront = "",
  ): ChatMessageRow =>
    row({
      timestamp,
      messageId,
      content: `${inFront}Sender (untrusted metadata):
\`\`\`json
{"label":"operator","id":"operator"}
\`\`\`

[Sun 2026-12-27 20:25 GMT+8] ${words}`,
    });
  const said = (entries: ReturnType<typeof buildTimeline>) =>
    entries.flatMap((e) => (e.kind === "message" ? [[e.role, e.text] as const] : []));

  it("the turn after a stop is the user's words once, live as after a reload", () => {
    // Live, one message is two rows: the gateway's own echo of the words, then the row the
    // engine stores, the note in front of its envelope. The note kept the envelope on screen
    // and the row read as a second bubble opening with 「Note: The previous agent run was
    // aborted…」 (2026-12-27).
    const noted = enveloped("新话题", "u2", 2, `${ABORT_NOTE}\n\n`);
    const live = buildTimeline({
      rows: [row({ timestamp: 1, messageId: "u1", content: "新话题" }), noted],
      runs: [],
      finals: {},
    });
    expect(said(live)).toEqual([["user", "新话题"]]);
    // After a reload only the stored row is left, and it reads the same.
    expect(said(buildTimeline({ rows: [noted], runs: [], finals: {} }))).toEqual([
      ["user", "新话题"],
    ]);
  });

  it("two turns with the same words stay two after a reload, both rows in the envelope", () => {
    // The mirror rule took any identical user row for the gateway's re-persisted copy. After a
    // reload every row is the stored one, so the second of two same-word messages was swallowed
    // and its reply stood under the first.
    const again = buildTimeline({
      rows: [
        enveloped("再来一次", "u1", 1),
        assistant("第一次的回答", 2, "a1"),
        enveloped("再来一次", "u2", 3),
        assistant("第二次的回答", 4, "a2"),
      ],
      runs: [],
      finals: {},
    });
    expect(said(again)).toEqual([
      ["user", "再来一次"],
      ["assistant", "第一次的回答"],
      ["user", "再来一次"],
      ["assistant", "第二次的回答"],
    ]);
  });

  it("a reply stays on screen when the next turn's reply opens with the same words", () => {
    // A life assistant says 「好的。」 often. The snapshot rule took the first reply for an
    // earlier save of the second — its text is a prefix — and the first turn lost its answer
    // as soon as the second landed (2026-12-27).
    const entries = buildTimeline({
      rows: [
        enveloped("收到", "u1", 1),
        assistant("好的。", 2, "a1"),
        enveloped("谢谢", "u2", 3),
        assistant("好的。周末的安排我记下了。", 4, "a2"),
      ],
      runs: [],
      finals: {},
    });
    expect(said(entries)).toEqual([
      ["user", "收到"],
      ["assistant", "好的。"],
      ["user", "谢谢"],
      ["assistant", "好的。周末的安排我记下了。"],
    ]);
  });

  it("the stored turn of a user message reads as the words once, per-turn context or not", () => {
    // A user's turn as the transcript stores it for the model (session file 2026-11-28; a phone
    // showed it 2026-12-24): the envelope, the per-turn context, then the stamped words. The
    // context used to render as a second user bubble reading 「Current Mode: Hybrid …」.
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 1, messageId: "u1", content: "你的系统环境适合你工作吗" }),
        assistant("很适合", 300, "a1"),
        row({ timestamp: 400, messageId: "u2", content: STORED_TURN }),
      ],
      runs: [],
      finals: {},
    });
    expect(entries.map((e) => (e.kind === "message" ? e.text : ""))).toEqual([
      "你的系统环境适合你工作吗",
      "很适合",
    ]);
  });

  it("a reply that opens with one of the context's headings keeps it", () => {
    const reply = "## Current Mode: Hybrid\n这是我回复的第一段。\n\n第二段。";
    const entries = buildTimeline({
      rows: [row({ timestamp: 1, messageId: "u1", content: "你好" }), assistant(reply, 300, "a1")],
      runs: [],
      finals: {},
    });
    expect(entries.map((e) => (e.kind === "message" ? e.text : ""))).toEqual(["你好", reply]);
  });

  it("a run without rows still lands as a block; the injected failure marks the row", () => {
    const entries = buildTimeline({
      rows: [],
      runs: [run("r2", 50)],
      finals: {},
    });
    expect(entries).toHaveLength(1);
    expect(
      isInjectedFailureRow(
        row({
          role: "assistant",
          provider: "kaijibot",
          content: [{ type: "text", text: "⚠️ Agent failed before reply: x" }],
        }),
      ),
    ).toBe(true);
    expect(isInjectedFailureRow(row({ role: "assistant", provider: "zai" }))).toBe(false);
  });
});

describe("textOfContent", () => {
  it("joins text blocks and passes strings through", () => {
    expect(textOfContent("plain")).toBe("plain");
    expect(
      textOfContent([
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ]),
    ).toBe("ab");
    expect(textOfContent([{ type: "image" }])).toBe("");
    expect(textOfContent(null)).toBe("");
  });
});

describe("collapseAssistantRows", () => {
  it("drops empty assistant placeholders and older streaming snapshots (live capture 2026-12-20)", () => {
    const rows: ChatMessageRow[] = [
      row({ role: "assistant", content: [{ type: "text", text: "" }], timestamp: 10 }),
      row({ role: "assistant", content: [{ type: "text", text: "灯" }], timestamp: 20 }),
      row({ role: "assistant", content: [{ type: "text", text: "灯是夜里" }], timestamp: 30 }),
      row({
        role: "assistant",
        content: [{ type: "text", text: "灯是夜里的太阳" }],
        timestamp: 40,
      }),
      row({
        role: "assistant",
        content: [{ type: "text", text: "另一件事，与此无关" }],
        timestamp: 50,
      }),
      row({ role: "user", content: [{ type: "text", text: "写一篇 2500 字" }], timestamp: 60 }),
    ];
    const kept = collapseAssistantRows(rows);
    expect(kept.map((entry) => textOfContent(entry.content))).toEqual([
      "灯是夜里的太阳",
      "另一件事，与此无关",
      "写一篇 2500 字",
    ]);
  });

  it("identical failure notices from separate runs collapse to the newest", () => {
    const failure = "⚠️ Agent failed before reply: No API key";
    const rows: ChatMessageRow[] = [
      row({
        role: "assistant",
        provider: "kaijibot",
        content: [{ type: "text", text: failure }],
        timestamp: 1,
      }),
      row({
        role: "assistant",
        provider: "kaijibot",
        content: [{ type: "text", text: failure }],
        timestamp: 2,
      }),
    ];
    expect(collapseAssistantRows(rows)).toHaveLength(1);
  });

  it("buildTimeline uses the collapsed rows", () => {
    const entries = buildTimeline({
      rows: [
        row({ role: "assistant", content: [{ type: "text", text: "" }], timestamp: 10 }),
        row({ role: "assistant", content: [{ type: "text", text: "ab" }], timestamp: 20 }),
        row({ role: "assistant", content: [{ type: "text", text: "abc" }], timestamp: 30 }),
      ],
      runs: [],
      finals: {},
    });
    expect(entries.filter((entry) => entry.kind === "message")).toHaveLength(1);
  });
});

describe("the words of a stored turn", () => {
  const WORDS = "你的系统环境适合你工作吗";
  const quoted = "关于我的提示词：\n\n## Current Mode: Hybrid\n先执行任务……\n\n还有别的。";

  it("a user's turn is its words: the envelope, the per-turn context and the stamp are off", () => {
    expect(stripUserTurn(STORED_TURN)).toBe(WORDS);
    expect(stripUserTurn(STORED_TURN.slice(STORED_TURN.indexOf("## ")))).toBe(WORDS);
    expect(stripRowText(row({ content: STORED_TURN }))).toBe(WORDS);
  });

  it("the envelope alone still comes off as before", () => {
    expect(stripUserTurn(STORED_TURN.replace(/## Current Mode[^]*?\n\n(?=\[Thu)/, ""))).toBe(WORDS);
    expect(stripGatewayEnvelope(STORED_TURN)).toMatch(/^## Current Mode: Hybrid/);
  });

  // The turn after a stop carries the reply path's abort note ahead of the envelope (temporary
  // gateway, 2026-12-27). The envelope stripper anchors at the start of the text, so the note
  // kept the envelope and the stamp on screen as the user's own words.
  it("the abort note in front of a stored turn comes off with the envelope", () => {
    const note =
      "Note: The previous agent run was aborted by the user. Resume carefully or ask for clarification.";
    const envelopeAlone = STORED_TURN.replace(/## Current Mode[^]*?\n\n(?=\[Thu)/, "");
    expect(stripUserTurn(`${note}\n\n${STORED_TURN}`)).toBe(WORDS);
    expect(stripUserTurn(`${note}\n\n${envelopeAlone}`)).toBe(WORDS);
    expect(stripRowText(row({ content: `${note}\n\n${STORED_TURN}` }))).toBe(WORDS);
    expect(stripPreview(`${note}\n\n${STORED_TURN}`)).toBe(WORDS);
    // What a person wrote that merely opens like the note is their words.
    const own = "Note: The previous agent run was aborted by the user. 这句提示词是什么意思";
    expect(stripUserTurn(own)).toBe(own);
  });

  // A model that cannot take images gets the file's path in the user's turn (the agent reads it
  // to call the image tool). The bubble showed the gateway's own directory to the person.
  it("an image attached for a model without vision is named, not its path", () => {
    const stored = `[Thu 2026-12-25 10:00 GMT+8] 这是什么\n[image attached: /srv/kaijibot/media/inbound/2026-12-25/9f2c.png]`;
    expect(stripUserTurn(stored)).toBe("这是什么\n[image attached]");
    expect(stripRowText(row({ content: stored }))).toBe("这是什么\n[image attached]");
    // A reply that mentions the marker is the bot's own text (and a preview of unknown role is
    // read as a reply; the gateway collapses a user's preview before it leaves).
    expect(stripAssistantTurn("已读 [image attached: /srv/kaijibot/media/inbound/a.png]")).toBe(
      "已读 [image attached: /srv/kaijibot/media/inbound/a.png]",
    );
  });

  it("a document attached to the turn is its marker line, not its whole text", () => {
    const stored = [
      "[Thu 2026-12-25 10:00 GMT+8] 帮我看看这份",
      "[document attached: 报告.txt]",
      '<file name="报告.txt" mime="text/plain">',
      '<<<EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>',
      "Source: External",
      "---",
      "报告的第一段。",
      '<<<END_EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>',
      "</file>",
    ].join("\n");
    expect(stripUserTurn(stored)).toBe("帮我看看这份\n[document attached: 报告.txt]");
  });

  it("clean words pass through as written", () => {
    const text = "  ## 我的笔记\n今天做了什么  ";
    expect(stripUserTurn(text)).toBe(text);
    expect(stripPreview(text)).toBe(text);
  });

  it("a reply keeps a heading of the context it quotes, on the list and in a preview", () => {
    const reply = `## Current Mode: Hybrid\n这是我回复的第一段。\n\n第二段。`;
    expect(stripRowText(row({ role: "assistant", content: reply }))).toBe(reply);
    expect(stripRowText(row({ role: "assistant", content: quoted }))).toBe(quoted);
    expect(stripPreview(quoted)).toBe(quoted);
  });

  it("a preview reads a wrapped user's turn by its words", () => {
    expect(stripPreview(STORED_TURN)).toBe(WORDS);
  });

  it("a reply's directive tags come off; the stored turn keeps the one the model opened with", () => {
    const stored = "[[reply_to_current]]对，而且更准确地说。";
    expect(stripRowText(row({ role: "assistant", content: stored }))).toBe("对，而且更准确地说。");
    // Anywhere in the reply, in the shapes the system prompt allows; a preview reads it the same.
    const mid = "好的。[[ reply_to: abc-123 ]] 这是结果 [[audio_as_voice]]";
    expect(stripRowText(row({ role: "assistant", content: mid }))).toBe("好的。 这是结果 ");
    expect(stripPreview(mid)).toBe("好的。 这是结果 ");
    // What a person wrote is their words, tag or no tag.
    expect(stripRowText(row({ content: "[[reply_to_current]] 是什么意思" }))).toBe(
      "[[reply_to_current]] 是什么意思",
    );
  });
});

describe("hideStreamSnapshots", () => {
  const user = (text: string, at: number) => ({
    kind: "message" as const,
    role: "user" as const,
    text,
    at,
    messageId: `u${at}`,
    failed: false,
  });
  const reply = (text: string, at: number) => ({
    kind: "message" as const,
    role: "assistant" as const,
    text,
    at,
    messageId: `a${at}`,
    failed: false,
  });
  const block = (runId: string, at: number) => ({
    kind: "activity" as const,
    runId,
    run: run(runId, at),
    final: null,
  });

  it("while a run streams, its persisted snapshots step aside for the live bubble", () => {
    const entries = [user("你好", 100), block("r1", 200), reply("回", 300)];
    const hidden = hideStreamSnapshots(entries, "r1", "回答正在");
    expect(hidden.map((e) => e.kind)).toEqual(["message", "activity"]);
    // Nothing to hide: the same array comes back (no re-render).
    const untouched = hideStreamSnapshots(entries, "r1", "别的内容");
    expect(untouched).toBe(entries);
    expect(hideStreamSnapshots(entries, null, "回答")).toBe(entries);
    expect(hideStreamSnapshots(entries, "r1", "")).toBe(entries);
  });

  it("a message from before the stream, another run, or the user's next turn is never hidden", () => {
    const entries = [
      user("你好", 100),
      block("r1", 200),
      reply("我先查一下", 300),
      reply("回", 350),
      user("继续", 400),
      reply("回声", 500),
    ];
    const hidden = hideStreamSnapshots(entries, "r1", "回答");
    expect(hidden.map((e) => (e.kind === "message" ? e.text : e.kind))).toEqual([
      "你好",
      "activity",
      "我先查一下",
      "继续",
      "回声",
    ]);
  });

  it("a save that lands ahead of the throttled stream: the longest text wins and one copy shows", () => {
    // Live 2026-12-21: the gateway's save of the streaming message (the longer row) rendered
    // beside the shorter live bubble for about a second. The run's newest row IS that message —
    // the bubble shows its text and the row waits until the stream is over.
    const entries = [user("你好", 100), block("r1", 200), reply("回答正在生成，这是", 300)];
    const ahead = viewWhileStreaming(entries, "r1", "回答正在");
    expect(ahead.entries.map((e) => e.kind)).toEqual(["message", "activity"]);
    expect(ahead.streamText).toBe("回答正在生成，这是");
    // Caught up: the stream stands for the row again, with its own text.
    const caughtUp = viewWhileStreaming(entries, "r1", "回答正在生成，这是完整的回答");
    expect(caughtUp.entries).toHaveLength(2);
    expect(caughtUp.streamText).toBe("回答正在生成，这是完整的回答");
    // A row of the run's EARLIER message (written before a tool call) is not a save of the
    // stream, however the stream starts; only the newest row is read as one.
    const earlier = [
      user("你好", 100),
      block("r1", 200),
      reply("我先查一下", 300),
      reply("查到了", 350),
    ];
    const kept = viewWhileStreaming(earlier, "r1", "查");
    expect(kept.entries.map((e) => (e.kind === "message" ? e.text : e.kind))).toEqual([
      "你好",
      "activity",
      "我先查一下",
    ]);
    expect(kept.streamText).toBe("查到了");
    // The newest row reading as another message is never taken for the stream.
    const other = [user("你好", 100), block("r1", 200), reply("回答在别处", 300)];
    expect(viewWhileStreaming(other, "r1", "回答正在")).toEqual({
      entries: other,
      streamText: "回答正在",
    });
  });
});

// The gateway streams ONE text for a whole run: what the model said before a tool call and the
// reply after it, glued with nothing between (src/gateway/server-chat.ts,
// `resolveMergedAssistantText`; its test "preserves pre-tool assistant text when later segments
// stream as non-prefix snapshots"). The transcript keeps the reply as its own row. Found
// 2026-12-26: the glued text never matched that row, so the reply stood twice.
describe("the stream's glued text against the transcript's rows", () => {
  const REMARK = "我先看一下**配置文件**，再告诉你结论。";
  const REPLY = "看完了。\n\n**结论**：配置没问题。";
  const glued = `${REMARK}${REPLY}`;

  it("the reply's row is the final with the words said before it off its head", () => {
    expect(isFinalMirror(REPLY, glued, [REMARK])).toBe(true);
    expect(isFinalMirror(" 看完了。 **结论**：配置没问题。 ", glued, [REMARK])).toBe(true);
    expect(isFinalMirror(REPLY, REPLY)).toBe(true);
    // What the bot said on the way is a prefix of the final, not the reply.
    expect(isFinalMirror(REMARK, glued, [REMARK])).toBe(false);
    // Without the words said before it, a row the final merely ends with is another message.
    expect(isFinalMirror(REPLY, glued)).toBe(false);
    expect(isFinalMirror("没问题。", REPLY)).toBe(false);
  });

  it("the words the block already shows come off the head of the stream, in order", () => {
    expect(afterRemarks(glued, [REMARK])).toBe(REPLY);
    // The layout of whitespace is the stream's business; the words are what match.
    expect(afterRemarks("我先看一下 **配置文件** ，再告诉你结论。\n看完了。", [REMARK])).toBe(
      "看完了。",
    );
    // A remark the stream does not open with is not forced off; the ones before it still are.
    expect(afterRemarks(glued, ["别的话", REMARK])).toBe(glued);
    expect(afterRemarks("第一句第二句第三句", ["第一句", "别的", "第三句"])).toBe("第二句第三句");
    // Nothing to take off.
    expect(afterRemarks(glued, [])).toBe(glued);
    // The stream has not reached past the remark yet: nothing is left to show.
    expect(afterRemarks(REMARK, [REMARK])).toBe("");
    expect(afterRemarks(REMARK.slice(0, 8), [REMARK])).toBe(REMARK.slice(0, 8));
  });
});

import { describe, expect, it } from "vitest";
import type { ChatMessageRow } from "../rpc/chat.ts";
import {
  buildTimeline,
  collapseAssistantRows,
  hideStreamSnapshots,
  isGatewayNoteText,
  isInjectedFailureRow,
  isInternalContextText,
  isSyntheticTurn,
  mergeMessageRow,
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
  const assistant = (text: string, timestamp: number, messageId: string): ChatMessageRow =>
    row({ role: "assistant", content: text, timestamp, messageId, provider: "zai" });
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

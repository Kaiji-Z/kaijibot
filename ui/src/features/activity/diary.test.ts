import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { ActivityEntry } from "../../state/activityBuffer.ts";
import { diaryCardsOf } from "./diary.ts";

// D2 (.goal/SPEC-needs-you-activity.md §3): the diary folds the same rolling buffer one card per
// thing that happened. A card is a run: its stamp (替你做了 / 在等你 / 出错了), its result line
// (the reply's first line), why (the user's words when the buffer has them), what it touched and
// how long, and its steps for the drawer.

const T = 1_700_000_000_000;
const MAIN = "agent:main:main";

const entry = (event: string, payload: Record<string, unknown>): ActivityEntry => ({
  receivedAt: typeof payload.ts === "number" ? payload.ts : T,
  frame: { type: "event", event, payload } as GatewayFrame,
});

const start = (runId: string, sessionKey = MAIN, at = T) =>
  entry("agent", {
    runId,
    stream: "lifecycle",
    sessionKey,
    ts: at,
    data: { phase: "start", startedAt: at },
  });
const end = (runId: string, sessionKey = MAIN, at = T + 3000) =>
  entry("agent", {
    runId,
    stream: "lifecycle",
    sessionKey,
    ts: at,
    data: { phase: "end", endedAt: at },
  });
const tool = (
  runId: string,
  toolCallId: string,
  phase: "start" | "result",
  name: string,
  at: number,
  args?: Record<string, unknown>,
  isError = false,
) =>
  entry("agent", {
    runId,
    stream: "tool",
    sessionKey: MAIN,
    ts: at,
    data:
      phase === "start" ? { phase, name, toolCallId, args } : { phase, name, toolCallId, isError },
  });
const reply = (runId: string, text: string, at = T + 3000, state = "final") =>
  entry("chat", {
    runId,
    sessionKey: MAIN,
    state,
    ts: at,
    message: { role: "assistant", content: [{ type: "text", text }] },
  });

describe("diaryCardsOf", () => {
  it("a run with tool calls folds into one card: the reply's first line is its result, what it touched and how long beside it", () => {
    const [card, ...rest] = diaryCardsOf([
      start("r1"),
      tool("r1", "c1", "start", "exec", T + 100, { command: "ls -la" }),
      tool("r1", "c1", "result", "exec", T + 1100, undefined, false),
      tool("r1", "c2", "start", "read", T + 1200, { path: "README.md" }),
      tool("r1", "c2", "result", "read", T + 1900, undefined, false),
      reply("r1", "**结论**：目录里有三个文件\n第二行在这里\n第三行", T + 3000),
      end("r1"),
    ]);
    expect(rest).toHaveLength(0);
    expect(card).toMatchObject({
      id: "r1",
      botId: "main",
      sessionKey: MAIN,
      stamp: "done",
      startMs: T,
      endMs: T + 3000,
      result: "结论：目录里有三个文件",
      toolCount: 2,
    });
    expect(card.touched).toEqual(["ls -la", "README.md"]);
    expect(card.why).toBeNull();
    expect(card.steps.map((step) => step.kind)).toEqual(["tool", "tool", "reply"]);
    expect(card.steps[0]).toMatchObject({ object: "ls -la", durationMs: 1000, outcome: "done" });
    expect(card.steps[2]).toMatchObject({
      text: "**结论**：目录里有三个文件\n第二行在这里\n第三行",
    });
  });

  it("a plain reply with no tools is a card too, touching nothing", () => {
    const [card] = diaryCardsOf([start("r1"), reply("r1", "今天周三"), end("r1")]);
    expect(card).toMatchObject({ stamp: "done", result: "今天周三", toolCount: 0, touched: [] });
  });

  it("a failed run wears 出错了 and its result is the error's first line", () => {
    const [card] = diaryCardsOf([
      start("r1"),
      tool("r1", "c1", "start", "exec", T + 100, { command: "make" }),
      reply("r1", "429: rate limited\nwill retry later", T + 2000, "error"),
    ]);
    expect(card).toMatchObject({ stamp: "failed", endMs: T + 2000, result: "429: rate limited" });
    expect(card.steps.at(-1)).toMatchObject({ kind: "error" });
  });

  it("a run stopped by the user is not an error: done, with what it had said", () => {
    const [card] = diaryCardsOf([start("r1"), reply("r1", "好的，先到这里", T + 900, "aborted")]);
    expect(card).toMatchObject({ stamp: "done", endMs: T + 900, result: "好的，先到这里" });
  });

  it("a run waiting on a question wears 在等你: open, its result the question", () => {
    const [card] = diaryCardsOf([
      start("r1"),
      tool("r1", "c1", "start", "ask_user", T + 100, {
        question: "周报发到哪？",
        options: ["发到飞书", "发邮件"],
      }),
    ]);
    expect(card).toMatchObject({
      stamp: "waiting",
      endMs: null,
      result: "周报发到哪？",
      waitingFor: { kind: "question" },
    });
    expect(card.touched).toEqual([]);
    // A question is not a thing touched: the card's third line counts none (a lab card read
    // 「动了 {things} 等 1 项」 over an empty list, 2026-12-31).
    expect(card.toolCount).toBe(0);
    // Answered: the call gets its result and the run goes on to a reply — done.
    const [after] = diaryCardsOf([
      start("r1"),
      tool("r1", "c1", "start", "ask_user", T + 100, { question: "周报发到哪？" }),
      tool("r1", "c1", "result", "ask_user", T + 5000, undefined, false),
      reply("r1", "发到飞书了", T + 6000),
      end("r1", MAIN, T + 6000),
    ]);
    expect(after).toMatchObject({ stamp: "done", result: "发到飞书了", waitingFor: null });
  });

  it("a run waiting on an approval names the attention item; resolved, it waits no more", () => {
    const requested = entry("exec.approval.requested", {
      id: "ap1",
      request: { command: "rm -rf /tmp/x", sessionKey: MAIN },
      ts: T + 100,
    });
    const [card] = diaryCardsOf([start("r1"), requested]);
    expect(card).toMatchObject({
      stamp: "waiting",
      result: "rm -rf /tmp/x",
      waitingFor: { kind: "approval", itemId: "approval.exec:ap1" },
    });
    const [after] = diaryCardsOf([
      start("r1"),
      requested,
      entry("exec.approval.resolved", { id: "ap1", ts: T + 2000 }),
      reply("r1", "删好了", T + 4000),
      end("r1", MAIN, T + 4000),
    ]);
    expect(after).toMatchObject({ stamp: "done", result: "删好了", waitingFor: null });
  });

  it("a run still working with nothing waiting is no card yet; neither is a subagent's run", () => {
    expect(
      diaryCardsOf([
        start("r1"),
        tool("r1", "c1", "start", "exec", T + 100, { command: "sleep 9" }),
      ]),
    ).toEqual([]);
    expect(
      diaryCardsOf([
        start("sub1", "agent:main:subagent:x"),
        reply("sub1", "子任务完成", T + 500),
        end("sub1", "agent:main:subagent:x", T + 500),
      ]),
    ).toEqual([]);
  });

  it("why is the user's words when the buffer has them — a turn read back from the transcript", () => {
    const [card] = diaryCardsOf([
      entry("sessions.changed", {
        sessionKey: MAIN,
        phase: "start",
        runId: "hist:agent:main:main:3",
        ts: T,
        userText: "帮我看下 README 讲了什么\n再总结一下",
      }),
      tool("hist:agent:main:main:3", "c1", "start", "read", T + 100, { path: "README.md" }),
      reply("hist:agent:main:main:3", "README 讲的是安装步骤", T + 900),
    ]);
    expect(card.why).toBe("帮我看下 README 讲了什么");
  });

  it("why rides on a tool frame too: a turn the tail left open has no start frame", () => {
    const [card] = diaryCardsOf([
      entry("agent", {
        runId: "h9",
        stream: "tool",
        sessionKey: MAIN,
        ts: T + 100,
        userText: "问一下周报发到哪",
        data: {
          phase: "start",
          name: "ask_user",
          toolCallId: "c1",
          args: { question: "周报发到哪？" },
        },
      }),
    ]);
    expect(card).toMatchObject({
      stamp: "waiting",
      why: "问一下周报发到哪",
      result: "周报发到哪？",
    });
  });

  it("a tool edge that reaches the connection twice (its own and the mirror) is one step", () => {
    const [card] = diaryCardsOf([
      start("r1"),
      entry("agent", {
        runId: "r1",
        stream: "tool",
        sessionKey: MAIN,
        seq: 7,
        ts: T + 100,
        data: { phase: "start", name: "exec", toolCallId: "c1", args: { command: "ls" } },
      }),
      entry("session.tool", {
        runId: "r1",
        stream: "tool",
        sessionKey: MAIN,
        seq: 7,
        ts: T + 100,
        data: { phase: "start", name: "exec", toolCallId: "c1", args: { command: "ls" } },
      }),
      tool("r1", "c1", "result", "exec", T + 400, undefined, false),
      reply("r1", "好了", T + 500),
    ]);
    expect(card.toolCount).toBe(1);
    expect(card.steps).toHaveLength(2);
  });

  it("the third line names three things at most and counts the rest", () => {
    const [card] = diaryCardsOf([
      start("r1"),
      tool("r1", "c1", "start", "read", T + 100, { path: "a.md" }),
      tool("r1", "c1", "result", "read", T + 200, undefined, false),
      tool("r1", "c2", "start", "read", T + 300, { path: "b.md" }),
      tool("r1", "c2", "result", "read", T + 400, undefined, false),
      tool("r1", "c3", "start", "write", T + 500, { path: "c.md" }),
      tool("r1", "c3", "result", "write", T + 600, undefined, false),
      tool("r1", "c4", "start", "exec", T + 700, { command: "ls" }),
      tool("r1", "c4", "result", "exec", T + 800, undefined, false),
      reply("r1", "好了", T + 900),
    ]);
    expect(card.touched).toEqual(["a.md", "b.md", "c.md"]);
    expect(card.toolCount).toBe(4);
  });

  it("newest first", () => {
    const cards = diaryCardsOf([
      start("old"),
      reply("old", "早的事", T + 100),
      start("new", MAIN, T + 5000),
      reply("new", "晚的事", T + 6000),
    ]);
    expect(cards.map((card) => card.id)).toEqual(["new", "old"]);
  });
});

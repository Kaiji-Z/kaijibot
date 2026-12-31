import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { ActivityEntry } from "../../state/activityBuffer.ts";
import { laneRunsOf, nestLanes, objectOfArgs, verbOfTool, wallRowsOf } from "./derive.ts";

// T5.1: the two folds of the rolling buffer, exercised as pure functions — the wall's rows
// (verb / object / duration / outcome per edge) and the timeline's runs (state colors, the
// subagent nesting inside the containing parent).

const T = 1_700_000_000_000;

const entry = (event: string, payload: Record<string, unknown>, receivedAt = T): ActivityEntry => ({
  receivedAt,
  frame: { type: "event", event, payload } as GatewayFrame,
});

describe("wallRowsOf", () => {
  it("one row per edge: tool calls get verb, object, duration and outcome", () => {
    const rows = wallRowsOf([
      entry("agent", {
        runId: "r1",
        stream: "lifecycle",
        sessionKey: "agent:main:main",
        ts: T,
        data: { phase: "start", startedAt: T },
      }),
      entry("agent", {
        runId: "r1",
        stream: "tool",
        sessionKey: "agent:main:main",
        ts: T + 100,
        data: { phase: "start", name: "exec", toolCallId: "c1", args: { command: "echo hi" } },
      }),
      entry("agent", {
        runId: "r1",
        stream: "tool",
        sessionKey: "agent:main:main",
        ts: T + 2100,
        data: { phase: "result", name: "exec", toolCallId: "c1", isError: false },
      }),
      entry("chat", {
        runId: "r1",
        sessionKey: "agent:main:main",
        state: "final",
        ts: T + 3000,
        message: { role: "assistant", content: [{ type: "text", text: "输出是 hi\n第二行" }] },
      }),
    ]);
    expect(rows).toHaveLength(2); // a lifecycle start opens a run; it is not a wall row
    expect(rows[0]).toMatchObject({
      category: "tool",
      botId: "main",
      outcome: "done",
      durationMs: 2000,
    });
    expect(rows[0]?.object).toBe("echo hi");
    expect(rows[1]).toMatchObject({
      category: "message",
      verbKey: "activity.verbReply",
      outcome: "done",
    });
    expect(rows[1]?.object).toContain("hi");
    expect(rows[1]?.object).not.toContain("第二行");
  });

  it("spawn/send calls count as subtasks; a failing tool ends failed", () => {
    const rows = wallRowsOf([
      entry("agent", {
        stream: "tool",
        sessionKey: "agent:main:main",
        ts: T,
        data: {
          phase: "start",
          name: "sessions_spawn",
          toolCallId: "s1",
          args: { agentId: "writer", task: "查日志" },
        },
      }),
      entry("agent", {
        stream: "tool",
        sessionKey: "agent:main:main",
        ts: T + 500,
        data: { phase: "result", toolCallId: "s1", isError: true },
      }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: "subtask",
      verbKey: "activity.verbSpawn",
      outcome: "failed",
      durationMs: 500,
    });
  });

  it("a lifecycle error/abort becomes an error row; approvals become approval rows", () => {
    const rows = wallRowsOf([
      entry("agent", {
        runId: "r1",
        stream: "lifecycle",
        sessionKey: "agent:writer:main",
        ts: T,
        data: { phase: "start" },
      }),
      entry("agent", {
        runId: "r1",
        stream: "lifecycle",
        sessionKey: "agent:writer:main",
        ts: T + 10,
        data: { phase: "error", errorMessage: "boom happened" },
      }),
      entry("exec.approval.requested", { id: "a1", request: { command: "rm -rf /tmp/x" } }, T + 20),
      entry("exec.approval.resolved", { id: "a1" }, T + 30),
      entry("chat", {
        runId: "r2",
        sessionKey: "agent:main:main",
        state: "aborted",
        ts: T + 40,
        message: { content: "停" },
      }),
    ]);
    expect(rows.map((row) => row.category)).toEqual(["error", "approval", "approval", "error"]);
    expect(rows[0]).toMatchObject({ botId: "writer", outcome: "failed" });
    expect(rows[0]?.object).toContain("boom");
    expect(rows[1]).toMatchObject({ verbKey: "activity.verbApprovalWait", outcome: "running" });
    expect(rows[1]?.object).toContain("rm -rf");
    expect(rows[2]).toMatchObject({ verbKey: "activity.verbApprovalDone", outcome: "done" });
    expect(rows[3]).toMatchObject({ verbKey: "activity.verbStopped", outcome: "stopped" });
  });

  // R38 (spec §14.3): the details column tells a picked row's story — where it belongs, what
  // was called, what was said — and the address names the row by an id that survives the
  // buffer letting go of older frames.
  it("a row carries its run, its session, its arguments and its whole text", () => {
    const rows = wallRowsOf([
      entry("agent", {
        runId: "r1",
        stream: "tool",
        sessionKey: "agent:main:main",
        ts: T + 100,
        data: { phase: "start", name: "exec", toolCallId: "c1", args: { command: "echo hi" } },
      }),
      entry("chat", {
        runId: "r1",
        sessionKey: "agent:main:main",
        state: "final",
        ts: T + 3000,
        message: { role: "assistant", content: [{ type: "text", text: "line one\nline two" }] },
      }),
    ]);
    expect(rows[0]).toMatchObject({
      runId: "r1",
      sessionKey: "agent:main:main",
      toolName: "exec",
      args: { command: "echo hi" },
    });
    expect(rows[1]).toMatchObject({ runId: "r1", text: "line one\nline two" });
    expect(rows[1]?.object).toBe("line one");
  });

  // R38 live: a reply that opens with a code block showed three backticks as its one line.
  it("a reply's one line skips the code fence and blank lines it opens with", () => {
    const reply = (text: string, ts: number) =>
      entry("chat", {
        runId: "r1",
        sessionKey: "agent:main:main",
        state: "final",
        ts,
        message: { role: "assistant", content: [{ type: "text", text }] },
      });
    const rows = wallRowsOf([
      reply("# 标题\n\n```bash\nls -1 | head -5\n```", T),
      reply("```\nfirst\n```", T + 10),
      reply("\n\n  第二种：先说话  ", T + 20),
      reply("```\n```\n", T + 30),
      // Seen live 2026-12-22: a bot's reply led with bold, and the row (and the board card
      // under it) showed the marks.
      reply("**结论：9.9 更大。**", T + 40),
    ]);
    expect(rows.map((row) => row.object)).toEqual([
      "标题",
      "first",
      "第二种：先说话",
      "```",
      "结论：9.9 更大。",
    ]);
    // The details column keeps the whole text either way.
    expect(rows[0]?.text).toBe("# 标题\n\n```bash\nls -1 | head -5\n```");
  });

  it("a row's id is its frame's time and ordinal, so it stays put when older frames scroll out", () => {
    const frames = [
      entry("agent", {
        runId: "r1",
        stream: "tool",
        sessionKey: "agent:main:main",
        ts: T,
        data: { phase: "start", name: "read", toolCallId: "c1", args: { path: "a.md" } },
      }),
      entry("agent", {
        runId: "r2",
        stream: "tool",
        sessionKey: "agent:main:main",
        ts: T + 5000,
        data: { phase: "start", name: "read", toolCallId: "c2", args: { path: "b.md" } },
      }),
    ];
    const before = wallRowsOf(frames);
    const after = wallRowsOf(frames.slice(1));
    expect(before.map((row) => row.id)).toEqual([`w${T}-0`, `w${T + 5000}-0`]);
    expect(after.map((row) => row.id)).toEqual([`w${T + 5000}-0`]);
    // Two frames in the same millisecond still tell apart.
    const twins = wallRowsOf([...frames, { ...frames[1]!, receivedAt: frames[1]!.receivedAt + 1 }]);
    expect(new Set(twins.map((row) => row.id)).size).toBe(3);
  });

  // R38, found live: the gateway sends a tool event only to the connection that started the run
  // and mirrors it to every session subscriber as `session.tool` — so another tab sees the mirror
  // alone, and the starting tab sees both of them.
  const toolEdge = (seq: number, ts: number, data: Record<string, unknown>) => ({
    runId: "r1",
    seq,
    stream: "tool",
    sessionKey: "agent:main:main",
    ts,
    data,
  });
  const READ_START = toolEdge(4, T, {
    phase: "start",
    name: "read",
    toolCallId: "c1",
    args: { path: "a.md" },
  });
  const READ_END = toolEdge(5, T + 900, { phase: "result", name: "read", toolCallId: "c1" });
  const mirror = (payload: Record<string, unknown>) => ({
    receivedAt: payload.ts as number,
    frame: {
      type: "event",
      event: "session.tool",
      payload: { ...payload, session: { key: "agent:main:main", status: "running" } },
    } as GatewayFrame,
  });

  it("a tool call that arrives only as the session.tool mirror is a row like any other", () => {
    const rows = wallRowsOf([mirror(READ_START), mirror(READ_END)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      botId: "main",
      runId: "r1",
      category: "tool",
      verbKey: "activity.verbRead",
      object: "a.md",
      args: { path: "a.md" },
      outcome: "done",
      durationMs: 900,
    });
  });

  it("the starting connection sees the edge twice — its own frame and the mirror — and gets one row", () => {
    const own = (payload: Record<string, unknown>) => entry("agent", payload);
    // The gateway sends the connection's own frame first; either order gives the same row.
    for (const order of [
      [own(READ_START), mirror(READ_START), own(READ_END), mirror(READ_END)],
      [mirror(READ_START), own(READ_START), mirror(READ_END), own(READ_END)],
    ]) {
      const rows = wallRowsOf(order as ActivityEntry[]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ toolName: "read", outcome: "done", durationMs: 900 });
    }
  });
});

describe("laneRunsOf", () => {
  it("folds lifecycle edges into runs; chat endings close them as a fallback", () => {
    const runs = laneRunsOf(
      [
        entry("agent", {
          runId: "r1",
          stream: "lifecycle",
          sessionKey: "agent:main:main",
          ts: T,
          data: { phase: "start", startedAt: T },
        }),
        entry("agent", {
          runId: "r1",
          stream: "lifecycle",
          sessionKey: "agent:main:main",
          ts: T + 4000,
          data: { phase: "end", endedAt: T + 4000 },
        }),
        entry("agent", {
          runId: "r2",
          stream: "lifecycle",
          sessionKey: "agent:writer:main",
          ts: T + 1000,
          data: { phase: "start" },
        }),
        entry("chat", {
          runId: "r2",
          sessionKey: "agent:writer:main",
          state: "aborted",
          ts: T + 2000,
        }),
      ],
      T + 10_000,
    );
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({
      runId: "r1",
      botId: "main",
      state: "done",
      startMs: T,
      endMs: T + 4000,
    });
    expect(runs[1]).toMatchObject({
      runId: "r2",
      botId: "writer",
      state: "aborted",
      endMs: T + 2000,
    });
  });

  it("a still-open run uses the caller's now; subagent sessions nest into the containing parent", () => {
    const runs = laneRunsOf(
      [
        entry("agent", {
          runId: "p1",
          stream: "lifecycle",
          sessionKey: "agent:main:main",
          ts: T,
          data: { phase: "start", startedAt: T },
        }),
        entry("agent", {
          runId: "c1",
          stream: "lifecycle",
          sessionKey: "agent:main:subagent:abc",
          ts: T + 1000,
          data: { phase: "start", startedAt: T + 1000 },
        }),
        entry("agent", {
          runId: "c1",
          stream: "lifecycle",
          sessionKey: "agent:main:subagent:abc",
          ts: T + 3000,
          data: { phase: "end", endedAt: T + 3000 },
        }),
      ],
      T + 9000,
    );
    expect(runs).toHaveLength(2);
    expect(runs.find((run) => run.runId === "p1")).toMatchObject({
      state: "running",
      endMs: T + 9000,
      subtask: false,
    });
    expect(runs.find((run) => run.runId === "c1")).toMatchObject({
      subtask: true,
      parentId: "p1",
      state: "done",
    });
  });

  it("nestLanes picks the tightest containing parent and leaves stray subtasks un-nested", () => {
    const base = (over: Partial<Parameters<typeof nestLanes>[0][number]>) => ({
      runId: "",
      botId: "main",
      sessionKey: "agent:main:main",
      startMs: 0,
      endMs: 0,
      state: "done" as const,
      subtask: false,
      ...over,
    });
    const grandparent = base({ runId: "gp", startMs: 0, endMs: 10_000 });
    const parent = base({ runId: "p", startMs: 1000, endMs: 6000 });
    const child = base({
      runId: "c",
      sessionKey: "agent:main:subagent:abc",
      subtask: true,
      startMs: 2000,
      endMs: 3000,
    });
    const stray = base({
      runId: "s",
      sessionKey: "agent:main:subagent:zzz",
      subtask: true,
      startMs: 20_000,
      endMs: 21_000,
    });
    const nested = nestLanes([grandparent, parent, child, stray]);
    expect(nested.find((run) => run.runId === "c")?.parentId).toBe("p");
    expect(nested.find((run) => run.runId === "s")?.parentId).toBeUndefined();
  });
});

// D2 (.goal/SPEC-needs-you-activity.md §3): a question is read as a question — on the wall's
// row and on the diary's step alike (it used to read 「使用」).
describe("a tool's verb and object", () => {
  it("ask_user asks; its object is the question", () => {
    expect(verbOfTool("ask_user")).toBe("activity.verbAsk");
    expect(objectOfArgs({ question: "周报发到哪？", options: ["a", "b"] }, "ask_user")).toBe(
      "周报发到哪？",
    );
    expect(verbOfTool("something_else")).toBe("activity.verbOther");
  });
});

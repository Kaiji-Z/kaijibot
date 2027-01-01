import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatCorrectionsPrompt } from "../../cognitive/correction/injector.js";
import type { CorrectionRecord } from "../../cognitive/correction/types.js";
import { buildModePromptSection } from "../../cognitive/mode-router.js";
import { resolveSessionTranscriptPath } from "../../config/sessions/paths.js";
import type { SessionEntry } from "../../config/sessions/types.js";
import { stripPerTurnContext } from "../../shared/per-turn-context.js";
import {
  HANDOVER_ACK_SENTENCE,
  HANDOVER_BUDGET,
  HANDOVER_HEADING,
  HANDOVER_MARKERS,
  buildHandoverExcerpt,
  readHandoverRows,
  resolveHandoverExcerpt,
} from "./handover-excerpt.js";

/**
 * A conversation that moves to a vendor's agent hands it, inside the first turn, what was said
 * before — from the session transcript, the one record of the conversation whichever backend
 * answered (dispatch-acp.ts). The budget and what is kept are Orca's
 * (`agent-session-handoff-context.ts`): 36,000 characters in all, 8,000 per message, 8,000 of
 * tool evidence, a tool input 1,000 and a tool output 2,000, nothing under 256; the first
 * message and the latest exchange whole, one tool pair per turn, the middle of what does not
 * fit left out with a marker saying so.
 */

function userRow(text: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: "message", message: { role: "user", content: text, ...extra } });
}

function assistantRow(text: string, provider = "zai", extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content: text ? [{ type: "text", text }] : [],
      provider,
      model: "some-model",
      stopReason: "stop",
      ...extra,
    },
  });
}

function toolCallRow(provider: string, calls: Array<{ id: string; name: string; args: string }>) {
  return JSON.stringify({
    type: "message",
    message: {
      role: "assistant",
      content: calls.map((call) => ({
        type: "toolCall",
        id: call.id,
        name: call.name,
        arguments: JSON.parse(call.args),
      })),
      provider,
      stopReason: "toolUse",
    },
  });
}

function toolResultRow(callId: string, toolName: string, text: string) {
  return JSON.stringify({
    type: "message",
    message: {
      role: "toolResult",
      toolCallId: callId,
      toolName,
      content: [{ type: "text", text }],
    },
  });
}

function transcript(...rows: string[]): string {
  return [JSON.stringify({ type: "session", id: "session-1" }), ...rows].join("\n");
}

const STAMPED = "[Fri 2027-01-01 21:24 GMT+8] 记住：暗号是 blue-42";

const CORRECTION: CorrectionRecord[] = [
  {
    id: "c1",
    domain: "KaijiBot",
    trigger: "用户问配置文件在哪",
    mistake: "答成了 ~/.openclaw/openclaw.json",
    correction: "配置在 ~/.kaijibot/kaijibot.json",
    provenance: "user",
    reinforcedCount: 3,
    createdAt: 1,
    lastReinforced: 2,
  },
];

const pathsToRemove: string[] = [];
afterEach(async () => {
  for (const pathToRemove of pathsToRemove.splice(0)) {
    await fs.rm(pathToRemove, { recursive: true, force: true });
  }
});

describe("the rows of a transcript a vendor's agent has not seen", () => {
  it("are the ones after its last accepted turn", () => {
    const rows = readHandoverRows({
      transcript: transcript(
        userRow("第一句"),
        assistantRow("第一答", "antigravity"),
        userRow("暗号是 blue-42"),
        assistantRow("记住了。", "zai"),
        userRow("还有呢"),
      ),
      backend: "antigravity",
    });

    expect(rows).toEqual([
      { role: "user", text: "暗号是 blue-42" },
      { role: "assistant", text: "记住了。", toolCalls: [] },
      { role: "user", text: "还有呢" },
    ]);
  });

  it("are not the results of the tools the agent itself called: it read them as it worked", () => {
    // The lab, 2027-01-02: the first turn after a switch called tools and gave no answer (a
    // permission the driver did not answer); the next turn's excerpt carried those tool results
    // back to the agent that had just produced them.
    const rows = readHandoverRows({
      transcript: transcript(
        userRow("记住：暗号是 blue-42"),
        assistantRow("记住了。", "zai"),
        userRow("暗号是什么？"),
        toolCallRow("antigravity", [
          { id: "call-1", name: "read_file", args: '{"path":"memory.md"}' },
        ]),
        toolResultRow("call-1", "read_file", "记忆文件内容"),
        userRow("再确认一次，暗号是什么？"),
      ),
      backend: "antigravity",
    });
    expect(rows).toEqual([{ role: "user", text: "再确认一次，暗号是什么？" }]);
  });

  it("leave out the answer to a prompt the gateway wrote, with the prompt", () => {
    const rows = readHandoverRows({
      transcript: transcript(
        userRow(
          "A new session was started via /new or /reset. Run your Session Startup sequence - read the required files before responding to the user.\nCurrent time: Saturday, January 2nd, 2027 - 2:02 AM (Asia/Shanghai)",
        ),
        assistantRow("lab-scripted 收到：A new session was started…"),
        userRow("记住：暗号是 blue-42"),
        assistantRow("记住了。"),
      ),
      backend: "antigravity",
    });
    expect(rows).toEqual([
      { role: "user", text: "记住：暗号是 blue-42" },
      { role: "assistant", text: "记住了。", toolCalls: [] },
    ]);
  });

  it("read the embedded loop's own rows too, whose text is a block and not a string", () => {
    // The lab, 2027-01-02: the embedded loop stores a user's words as one text block; the first
    // excerpt after a switch carried the embedded answer and not what the user had said.
    const rows = readHandoverRows({
      transcript: transcript(
        JSON.stringify({
          type: "message",
          message: {
            role: "user",
            content: [
              {
                type: "text",
                text: `${STAMPED}`,
              },
            ],
          },
        }),
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "记住了。" }],
            provider: "zai",
            stopReason: "stop",
          },
        }),
      ),
      backend: "antigravity",
    });
    expect(rows).toEqual([
      { role: "user", text: "记住：暗号是 blue-42" },
      { role: "assistant", text: "记住了。", toolCalls: [] },
    ]);
  });

  it("are every row when the agent answered none of the conversation", () => {
    const rows = readHandoverRows({
      transcript: transcript(userRow("第一句"), assistantRow("第一答"), userRow("第二句")),
      backend: "antigravity",
    });
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant", "user"]);
  });

  it("come back after a turn of the agent's that failed: the message it did not answer travels again", () => {
    const rows = readHandoverRows({
      transcript: transcript(
        userRow("第一句"),
        assistantRow("第一答", "antigravity"),
        userRow("没答上的那句"),
        assistantRow("", "antigravity", {
          content: [{ type: "text", text: "出错前的半句" }],
          stopReason: "error",
        }),
      ),
      backend: "antigravity",
    });
    expect(rows).toEqual([{ role: "user", text: "没答上的那句" }]);
  });

  it("are every row of the conversation when the session started with this turn: it has seen nothing, not even what a session before it answered", () => {
    // The lab, 2027-01-02: a conversation went vendor → KaijiBot's own model → vendor. The
    // switch-back opened a new session, and its first turn's excerpt held only the rows since the
    // old session's last answer — the fact the user had told the old one was not in it.
    const rows = readHandoverRows({
      transcript: transcript(
        userRow("记住：预约码是 7731"),
        toolCallRow("antigravity", [
          { id: "call-1", name: "write_file", args: '{"path":"memory.md"}' },
        ]),
        toolResultRow("call-1", "write_file", "completed"),
        assistantRow("记下了：预约码 7731。", "antigravity"),
        assistantRow("Model set to zai/glm-5.4.", "kaijibot"),
        userRow("预约码是什么？"),
        assistantRow("预约码是 7731。", "zai"),
      ),
      backend: "antigravity",
      sessionStartedWithThisTurn: true,
    });

    expect(rows).toEqual([
      { role: "user", text: "记住：预约码是 7731" },
      {
        role: "assistant",
        text: "",
        toolCalls: [{ callId: "call-1", name: "write_file", input: '{"path":"memory.md"}' }],
      },
      {
        role: "toolResult",
        callId: "call-1",
        toolName: "write_file",
        output: "completed",
        isError: false,
      },
      { role: "assistant", text: "记下了：预约码 7731。", toolCalls: [] },
      { role: "user", text: "预约码是什么？" },
      { role: "assistant", text: "预约码是 7731。", toolCalls: [] },
    ]);
  });

  it("are the user's words as they typed them: the envelope and the per-turn context come off", () => {
    const rows = readHandoverRows({
      transcript: transcript(
        // The stored turn as the embedded path builds it: the envelope, the per-turn context
        // (the real sections), then the words.
        userRow(
          [
            "[Fri 2027-01-01 21:24 GMT+8]",
            formatCorrectionsPrompt(CORRECTION, "zh"),
            buildModePromptSection("hybrid"),
            "记住：暗号是 blue-42",
          ].join("\n\n"),
        ),
      ),
      backend: "antigravity",
    });
    expect(rows).toEqual([{ role: "user", text: "记住：暗号是 blue-42" }]);
  });

  it("leave out thinking, KaijiBot's own command replies, and a run no person started", () => {
    const rows = readHandoverRows({
      transcript: transcript(
        userRow("第一句"),
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            content: [{ type: "thinking", thinking: "让我想想" }],
            provider: "zai",
            stopReason: "stop",
          },
        }),
        assistantRow("- gemini-4-carbon-low — Gemini Carbon (Low) (current)", "kaijibot", {
          model: "gateway-injected",
        }),
        userRow(
          "System: [Fri 2027-01-01 21:00 GMT+8] [heartbeat] Regular heartbeat\n\nRead HEARTBEAT.md if it exists…",
        ),
        userRow("Result: 42", {
          provenance: { kind: "inter_session", sourceTool: "sessions_spawn" },
        }),
        assistantRow("第一答"),
        userRow("/model status"),
        userRow("第二句"),
      ),
      backend: "antigravity",
    });
    expect(rows).toEqual([
      { role: "user", text: "第一句" },
      { role: "assistant", text: "第一答", toolCalls: [] },
      { role: "user", text: "第二句" },
    ]);
  });

  it("keep a tool call with its result, and the answer after it", () => {
    const rows = readHandoverRows({
      transcript: transcript(
        userRow("文件里写了什么"),
        toolCallRow("zai", [{ id: "call-1", name: "read_file", args: '{"path":"notes.md"}' }]),
        toolResultRow("call-1", "read_file", "暗号 blue-42"),
        assistantRow("写的是暗号 blue-42。"),
      ),
      backend: "antigravity",
    });
    expect(rows).toEqual([
      { role: "user", text: "文件里写了什么" },
      {
        role: "assistant",
        text: "",
        toolCalls: [{ callId: "call-1", name: "read_file", input: '{"path":"notes.md"}' }],
      },
      {
        role: "toolResult",
        callId: "call-1",
        toolName: "read_file",
        output: "暗号 blue-42",
        isError: false,
      },
      { role: "assistant", text: "写的是暗号 blue-42。", toolCalls: [] },
    ]);
  });

  it("are none without a transcript, with one that cannot be read, or without an entry", async () => {
    expect(
      await resolveHandoverExcerpt({
        agentId: "main",
        sessionKey: "agent:main:main",
        backend: "antigravity",
      }),
    ).toBe("");
    const missing = path.join(os.tmpdir(), "kaijibot-handover-missing.jsonl");
    expect(
      await resolveHandoverExcerpt({
        agentId: "main",
        sessionKey: "agent:main:main",
        backend: "antigravity",
        sessionEntry: { sessionId: "session-1", sessionFile: missing } as SessionEntry,
      }),
    ).toBe("");
    expect(
      await resolveHandoverExcerpt({
        agentId: "main",
        sessionKey: "agent:main:main",
        backend: "antigravity",
        transcript: "not json at all\n{",
      }),
    ).toBe("");
  });

  it("are read from the conversation's transcript file, where the agent's transcripts live", async () => {
    const sessionFile = resolveSessionTranscriptPath("handover-session-1", "main");
    await fs.mkdir(path.dirname(sessionFile), { recursive: true });
    pathsToRemove.push(sessionFile);
    await fs.writeFile(
      sessionFile,
      transcript(userRow(STAMPED), assistantRow("记住了，暗号是 blue-42。")),
      "utf-8",
    );
    const excerpt = await resolveHandoverExcerpt({
      agentId: "main",
      sessionKey: "agent:main:main",
      backend: "antigravity",
      sessionEntry: { sessionId: "handover-session-1", sessionFile } as SessionEntry,
    });
    expect(excerpt).toContain("blue-42");
  });

  it("hand the whole conversation to a session that has answered nothing, and the rest of one that was there", async () => {
    const conversation = transcript(
      userRow("记住：预约码是 7731"),
      assistantRow("记下了：预约码 7731。", "antigravity"),
      userRow("预约码是什么？"),
      assistantRow("预约码是 7731。", "zai"),
    );
    const fresh = await resolveHandoverExcerpt({
      agentId: "main",
      sessionKey: "agent:main:main",
      backend: "antigravity",
      transcript: conversation,
      sessionStartedWithThisTurn: true,
    });
    expect(fresh).toContain("[user] 记住：预约码是 7731");
    expect(fresh).toContain("[assistant] 记下了：预约码 7731。");
    expect(fresh).toContain("[assistant] 预约码是 7731。");

    // The session that answered earlier has seen its own turn: only what came after travels.
    const seen = await resolveHandoverExcerpt({
      agentId: "main",
      sessionKey: "agent:main:main",
      backend: "antigravity",
      transcript: conversation,
    });
    expect(seen).not.toContain("记住：预约码是 7731");
    expect(seen).toContain("[user] 预约码是什么？");
    expect(seen).toContain("[assistant] 预约码是 7731。");
  });

  it("read from the transcript that a switch opened a session: its reply is stored, and an answer of the vendor after it is the session's own", async () => {
    // The turn after the bare `/model <vendor>/<model>`: the session is simply there, and
    // nothing in the dispatch says it is new. The reply that opened it is in the transcript.
    const switchBack = `Model set to antigravity/gemini-4-carbon-low (Gemini Carbon (Low)). ${HANDOVER_ACK_SENTENCE}`;
    const read = (transcriptText: string) =>
      resolveHandoverExcerpt({
        agentId: "main",
        sessionKey: "agent:main:main",
        backend: "antigravity",
        transcript: transcriptText,
      });
    const before = [
      userRow("记住：预约码是 7731"),
      assistantRow("记下了：预约码 7731。", "antigravity"),
      assistantRow("Model set to zai/glm-5.4.", "kaijibot"),
      userRow("预约码是什么？"),
      assistantRow("预约码是 7731。", "zai"),
    ];

    // Nothing answered since the switch opened the session: the whole conversation travels.
    const opened = await read(
      transcript(...before, assistantRow(switchBack, "kaijibot", { model: "gateway-injected" })),
    );
    expect(opened).toContain("[user] 记住：预约码是 7731");
    expect(opened).toContain("[assistant] 记下了：预约码 7731。");
    expect(opened).toContain("[assistant] 预约码是 7731。");
    expect(opened).not.toContain("Model set to");

    // An answer of the vendor after the opening: the session has seen up to there.
    const answered = await read(
      transcript(
        ...before,
        assistantRow(switchBack, "kaijibot", { model: "gateway-injected" }),
        userRow("预约码是什么？"),
        assistantRow("预约码是 7731。", "antigravity"),
        userRow("再说一遍？"),
      ),
    );
    expect(answered).not.toContain("记住：预约码是 7731");
    expect(answered).toContain("[user] 再说一遍？");
    expect(answered).not.toContain("[user] 预约码是什么？");

    // The reply of a switch that kept the session (the same vendor, another model) has no such
    // sentence: the session has the conversation already.
    const kept = await read(
      transcript(
        ...before,
        assistantRow("Model set to antigravity/gemini-4-neon-low.", "kaijibot", {
          model: "gateway-injected",
        }),
        userRow("预约码是什么？"),
      ),
    );
    expect(kept).not.toContain("记住：预约码是 7731");
    expect(kept).toContain("[user] 预约码是什么？");
  });
});

describe("the excerpt handed to the vendor's agent", () => {
  it("is nothing without rows", () => {
    expect(buildHandoverExcerpt([])).toBe("");
  });

  it("opens with its heading, names who said what, and is one block — no blank line in it", () => {
    const excerpt = buildHandoverExcerpt([
      { role: "user", text: "暗号是 blue-42" },
      { role: "assistant", text: "记住了。\n\n第二段。", toolCalls: [] },
      { role: "user", text: "暗号是什么？" },
    ]);
    const lines = excerpt.split("\n");
    expect(lines[0]).toBe(HANDOVER_HEADING);
    expect(excerpt).toContain("[user] 暗号是 blue-42");
    expect(excerpt).toContain("[assistant] 记住了。 第二段。");
    expect(excerpt).toContain("[user] 暗号是什么？");
    expect(lines.slice(1).every((line) => line.trim().length > 0)).toBe(true);
    // The turn the agent reads carries it in front of the user's words; the stored turn shows the words.
    expect(stripPerTurnContext(`${excerpt}\n\n暗号是什么？`)).toBe("暗号是什么？");
  });

  it("keeps the first message and the latest exchange, and leaves the middle out with a marker, to the budget", () => {
    const rows = [
      { role: "user" as const, text: "FIRST-MSG 第一句" },
      ...Array.from({ length: 40 }, (_, index) => [
        { role: "user" as const, text: `中间第 ${index} 句 ${"长".repeat(900)}` },
        {
          role: "assistant" as const,
          text: `中间第 ${index} 答 ${"答".repeat(900)}`,
          toolCalls: [],
        },
      ]).flat(),
      { role: "user" as const, text: "LATEST-MSG 最后一句" },
    ];
    const excerpt = buildHandoverExcerpt(rows);

    expect(excerpt.startsWith(HANDOVER_HEADING)).toBe(true);
    expect(excerpt).toContain("FIRST-MSG 第一句");
    expect(excerpt).toContain("LATEST-MSG 最后一句");
    expect(excerpt).toContain(HANDOVER_MARKERS.messagesOmitted);
    expect(excerpt).not.toContain("中间第 0 句");
    expect(excerpt).toContain("中间第 39 答");
    expect(excerpt.length).toBeLessThanOrEqual(HANDOVER_BUDGET.total);
  });

  it("shortens a message that does not fit by its middle, with a marker", () => {
    const long = "甲".repeat(HANDOVER_BUDGET.message * 3);
    const excerpt = buildHandoverExcerpt([
      { role: "user", text: "开头" },
      { role: "assistant", text: long, toolCalls: [] },
      { role: "user", text: "结尾" },
    ]);
    const line = excerpt.split("\n").find((text) => text.startsWith("[assistant]")) ?? "";
    expect(line).toContain(HANDOVER_MARKERS.middleOmitted);
    expect(line.length).toBeLessThanOrEqual(HANDOVER_BUDGET.message + "[assistant] ".length);
    expect(excerpt).toContain("[user] 结尾");
  });

  it("fills the tool budget newest first, a tool input to 1,000 and a tool output to 2,000, and leaves out what does not fit with a marker", () => {
    const input = JSON.stringify({ query: "查".repeat(1500) });
    const output = "结".repeat(3_000);
    const excerpt = buildHandoverExcerpt([
      { role: "user", text: "查四样东西" },
      {
        role: "assistant",
        text: "",
        toolCalls: [1, 2, 3, 4].map((n) => ({ callId: `call-${n}`, name: "search", input })),
      },
      ...[1, 2, 3, 4].map((n) => ({
        role: "toolResult" as const,
        callId: `call-${n}`,
        toolName: "search",
        output,
        isError: false,
      })),
      { role: "assistant", text: "四样都查到了。", toolCalls: [] },
    ]);
    const inputLines = excerpt.split("\n").filter((line) => line.startsWith("[tool search input]"));
    const resultLines = excerpt
      .split("\n")
      .filter((line) => line.startsWith("[tool search result]"));
    // The newest two pairs whole (to their limits), the third to what was left, the oldest out.
    expect(inputLines.map((line) => /call-\d/.exec(line)?.[0])).toEqual([
      "call-2",
      "call-3",
      "call-4",
    ]);
    expect(resultLines.map((line) => /call-\d/.exec(line)?.[0])).toEqual([
      "call-2",
      "call-3",
      "call-4",
    ]);
    const newestInput = inputLines.find((line) => line.includes("call-4")) ?? "";
    const newestResult = resultLines.find((line) => line.includes("call-4")) ?? "";
    expect(newestInput).toContain(HANDOVER_MARKERS.middleOmitted);
    expect(newestInput.length).toBeLessThanOrEqual(
      "[tool search input] call-4 ".length +
        HANDOVER_BUDGET.toolInput +
        HANDOVER_MARKERS.middleOmitted.length,
    );
    expect(newestResult).toContain(HANDOVER_MARKERS.middleOmitted);
    expect(newestResult.length).toBeLessThanOrEqual(
      "[tool search result] call-4 ".length +
        HANDOVER_BUDGET.toolOutput +
        HANDOVER_MARKERS.middleOmitted.length,
    );
    expect(excerpt).toContain(HANDOVER_MARKERS.toolsOmitted);
    expect(excerpt).not.toContain("call-1");
    expect(excerpt).toContain("[assistant] 四样都查到了。");
  });

  it("names a tool result that failed", () => {
    const excerpt = buildHandoverExcerpt([
      { role: "user", text: "读文件" },
      {
        role: "assistant",
        text: "",
        toolCalls: [{ callId: "call-9", name: "read_file", input: '{"path":"x"}' }],
      },
      {
        role: "toolResult",
        callId: "call-9",
        toolName: "read_file",
        output: "ENOENT",
        isError: true,
      },
    ]);
    expect(excerpt).toContain("[tool read_file result error]");
    expect(excerpt).toContain("ENOENT");
  });
});

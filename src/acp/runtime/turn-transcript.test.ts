import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  onSessionTranscriptUpdate,
  type SessionTranscriptUpdate,
} from "../../sessions/transcript-events.js";
import { createAcpTurnRecorder, persistAcpTurnTranscript } from "./turn-transcript.js";
import type { AcpRuntimeEvent } from "./types.js";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

describe("createAcpTurnRecorder", () => {
  it("keeps the thought words, the answer, each tool call once with its last state, and the last usage", () => {
    const recorder = createAcpTurnRecorder();
    const events: AcpRuntimeEvent[] = [
      { type: "text_delta", text: "Let me ", stream: "thought" },
      { type: "text_delta", text: "look.", stream: "thought" },
      {
        type: "tool_call",
        text: "Listing files",
        title: "Listing files",
        toolCallId: "t1",
        status: "pending",
        input: { path: "." },
      },
      {
        type: "tool_call",
        text: "Listing files",
        toolCallId: "t1",
        status: "completed",
        output: "a.txt\nb.txt",
      },
      { type: "tool_call", text: "Reading b", title: "Reading b", toolCallId: "t2" },
      {
        type: "tool_call",
        text: "Reading b",
        toolCallId: "t2",
        status: "failed",
        output: "ENOENT",
      },
      { type: "status", text: "usage 1200/100000", tag: "usage_update", used: 1200, size: 100000 },
      { type: "text_delta", text: "Two files", stream: "output" },
      { type: "text_delta", text: ", one unreadable" },
      { type: "status", text: "usage 1400/100000", tag: "usage_update", used: 1400, size: 100000 },
      { type: "status", text: "mode ask", tag: "current_mode_update" },
      { type: "done", stopReason: "end_turn" },
    ];
    for (const event of events) {
      recorder.onEvent(event);
    }
    expect(recorder.record()).toEqual({
      thoughtText: "Let me look.",
      outputText: "Two files, one unreadable",
      toolCalls: [
        {
          id: "t1",
          name: "Listing files",
          input: { path: "." },
          output: "a.txt\nb.txt",
          status: "completed",
        },
        { id: "t2", name: "Reading b", status: "failed", output: "ENOENT" },
      ],
      used: 1400,
      size: 100000,
      stopReason: "end_turn",
    });
  });

  it("keeps the usage the agent stated for the turn when it ended", () => {
    const recorder = createAcpTurnRecorder();
    recorder.onEvent({ type: "text_delta", text: "Hello." });
    recorder.onEvent({
      type: "done",
      stopReason: "end_turn",
      usage: {
        inputTokens: 18639,
        outputTokens: 251,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thoughtTokens: 199,
        totalTokens: 18890,
      },
    });
    expect(recorder.record().usage).toEqual({
      inputTokens: 18639,
      outputTokens: 251,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      thoughtTokens: 199,
      totalTokens: 18890,
    });
  });

  it("gives a tool call without an id of its own an id, and keeps the agent's words when the turn fails", () => {
    const recorder = createAcpTurnRecorder();
    recorder.onEvent({ type: "tool_call", text: "Run command", title: "Run command" });
    recorder.onEvent({ type: "error", code: "ACP_TURN_FAILED", message: "agent went away" });
    const record = recorder.record();
    expect(record.toolCalls).toHaveLength(1);
    expect(record.toolCalls[0]?.id).toBeTruthy();
    expect(record.toolCalls[0]?.name).toBe("Run command");
    expect(record.error).toEqual({ code: "ACP_TURN_FAILED", message: "agent went away" });
    expect(record.stopReason).toBeUndefined();
  });
});

describe("persistAcpTurnTranscript", () => {
  let tempDir = "";
  let storePath = "";
  let sessionId = "";
  const sessionKey = "agent:main:acp:s1";

  function writeStore() {
    fs.writeFileSync(
      storePath,
      JSON.stringify({ [sessionKey]: { sessionId, chatType: "direct", channel: "feishu" } }),
      "utf-8",
    );
  }

  function readMessages(): Array<Record<string, unknown>> {
    const store = JSON.parse(fs.readFileSync(storePath, "utf-8")) as Record<
      string,
      { sessionFile?: string }
    >;
    const sessionFile = store[sessionKey]?.sessionFile;
    expect(sessionFile).toBeTruthy();
    return fs
      .readFileSync(sessionFile ?? "", "utf-8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.type === "message")
      .map((entry) => entry.message as Record<string, unknown>);
  }

  const turn = {
    thoughtText: "Let me look.",
    outputText: "Two files, one unreadable",
    toolCalls: [
      {
        id: "t1",
        name: "Listing files",
        input: { path: "." },
        output: "a.txt\nb.txt",
        status: "completed",
      },
      { id: "t2", name: "Reading b", status: "failed", output: "ENOENT" },
    ],
    used: 1400,
    size: 100000,
    stopReason: "end_turn",
  };

  beforeEach(() => {
    tempDir = fs.mkdtempSync("/tmp/kaijibot-acp-turn-transcript-");
    // The transcript file is named by session id under the agent's sessions dir, so each test
    // needs an id of its own to start from an empty file.
    sessionId = `sess-${randomUUID()}`;
    storePath = `${tempDir}/sessions.json`;
    writeStore();
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("writes the user's words, the work (thought, tool calls, their results) and the answer, under the backend and model that did it", async () => {
    await persistAcpTurnTranscript({
      body: "list the files",
      turn,
      provider: "antigravity",
      model: "gemini-3-pro",
      sessionKey,
      agentId: "main",
      storePath,
      cwd: tempDir,
    });
    const messages = readMessages();
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "toolResult",
      "assistant",
    ]);
    expect(messages[0]?.content).toBe("list the files");

    const work = messages[1] as Record<string, unknown>;
    expect(work.content).toEqual([
      { type: "thinking", thinking: "Let me look." },
      { type: "toolCall", id: "t1", name: "Listing files", arguments: { path: "." } },
      { type: "toolCall", id: "t2", name: "Reading b", arguments: {} },
    ]);
    expect(work).toMatchObject({
      role: "assistant",
      stopReason: "toolUse",
      provider: "antigravity",
      model: "gemini-3-pro",
      api: "acp",
    });

    expect(messages[2]).toMatchObject({
      role: "toolResult",
      toolCallId: "t1",
      toolName: "Listing files",
      isError: false,
      content: [{ type: "text", text: "a.txt\nb.txt" }],
    });
    expect(messages[3]).toMatchObject({
      role: "toolResult",
      toolCallId: "t2",
      toolName: "Reading b",
      isError: true,
    });
    expect((messages[3]?.content as Array<{ text: string }>)[0]?.text).toContain("ENOENT");

    const answer = messages[4] as Record<string, unknown>;
    expect(answer.content).toEqual([{ type: "text", text: "Two files, one unreadable" }]);
    expect(answer).toMatchObject({
      stopReason: "stop",
      provider: "antigravity",
      model: "gemini-3-pro",
      usage: {
        input: 1400,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 1400,
        cost: ZERO_COST,
      },
    });
  });

  it("announces each row it wrote, with its id, so a page shows the reply's provider and model the moment the turn lands", async () => {
    // C2 (.goal/SPEC-antigravity-quota.md): the gateway turns these announcements into the
    // live `session.message` frames; a turn that only names the file leaves the page's reply
    // without its metadata until a reload (lab, 2027-01-02).
    const updates: SessionTranscriptUpdate[] = [];
    const unsubscribe = onSessionTranscriptUpdate((update) => {
      if (typeof update !== "string") {
        updates.push(update);
      }
    });
    try {
      await persistAcpTurnTranscript({
        body: "list the files",
        turn,
        provider: "antigravity",
        model: "gemini-3-pro",
        sessionKey,
        agentId: "main",
        storePath,
        cwd: tempDir,
      });
    } finally {
      unsubscribe();
    }
    const rows = updates.filter((update) => update.message !== undefined);
    expect(rows.map((update) => (update.message as { role: string }).role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "toolResult",
      "assistant",
    ]);
    expect(rows.every((update) => typeof update.messageId === "string" && update.messageId)).toBe(
      true,
    );
    expect(rows.every((update) => update.sessionKey === sessionKey)).toBe(true);
    const answer = rows.at(-1)?.message as Record<string, unknown>;
    expect(answer).toMatchObject({
      role: "assistant",
      provider: "antigravity",
      model: "gemini-3-pro",
    });
  });

  it("writes one assistant message, thought first, when the turn only answered", async () => {
    await persistAcpTurnTranscript({
      body: "hi",
      turn: { thoughtText: "A greeting.", outputText: "Hello.", toolCalls: [] },
      provider: "antigravity",
      model: "gemini-3-pro",
      sessionKey,
      agentId: "main",
      storePath,
      cwd: tempDir,
    });
    const messages = readMessages();
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(messages[1]?.content).toEqual([
      { type: "thinking", thinking: "A greeting." },
      { type: "text", text: "Hello." },
    ]);
    expect(messages[1]).toMatchObject({ stopReason: "stop", model: "gemini-3-pro" });
  });

  it("maps the agent's stop reasons, and keeps a failed turn as an error with the agent's words", async () => {
    await persistAcpTurnTranscript({
      body: "stop",
      turn: { thoughtText: "", outputText: "Partly done", toolCalls: [], stopReason: "cancelled" },
      provider: "antigravity",
      model: "gemini-3-pro",
      sessionKey,
      agentId: "main",
      storePath,
      cwd: tempDir,
    });
    expect(readMessages()[1]).toMatchObject({ stopReason: "aborted" });

    await persistAcpTurnTranscript({
      body: "again",
      turn: {
        thoughtText: "",
        outputText: "",
        toolCalls: [],
        error: { code: "ACP_TURN_FAILED", message: "agent went away" },
      },
      provider: "antigravity",
      model: "",
      sessionKey,
      agentId: "main",
      storePath,
      cwd: tempDir,
    });
    const failed = readMessages().at(-1) as Record<string, unknown>;
    expect(failed).toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: "agent went away",
      model: "unknown",
    });
  });

  it("starts a transcript for a session the store has not seen", async () => {
    fs.writeFileSync(storePath, "{}", "utf-8");
    const result = await persistAcpTurnTranscript({
      body: "first",
      turn: { thoughtText: "", outputText: "Hello.", toolCalls: [] },
      provider: "antigravity",
      model: "gemini-3-pro",
      sessionKey,
      agentId: "main",
      storePath,
      cwd: tempDir,
    });
    expect(result?.sessionId).toBeTruthy();
    const messages = readMessages();
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("writes the tokens the agent stated for the turn, input and output apart", async () => {
    await persistAcpTurnTranscript({
      body: "hi",
      turn: {
        thoughtText: "",
        outputText: "Hello.",
        toolCalls: [],
        used: 18890,
        size: 1048576,
        stopReason: "end_turn",
        usage: {
          inputTokens: 18639,
          outputTokens: 251,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          thoughtTokens: 199,
          totalTokens: 18890,
        },
      },
      provider: "antigravity",
      model: "gemini-4-neon-high",
      sessionKey,
      agentId: "main",
      storePath,
      cwd: tempDir,
    });
    expect(readMessages().at(-1)?.usage).toEqual({
      input: 18639,
      output: 251,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 18890,
      cost: ZERO_COST,
    });
  });

  it("writes the quota that was left with the answer, for the reply metadata", async () => {
    const quota = {
      readAt: 1,
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remainingFraction: 0.5,
            },
          ],
        },
      ],
    };
    await persistAcpTurnTranscript({
      body: "hi",
      turn: { thoughtText: "", outputText: "Hello.", toolCalls: [], quota },
      provider: "antigravity",
      model: "gemini-3-pro",
      sessionKey,
      agentId: "main",
      storePath,
      cwd: tempDir,
    });
    expect(readMessages().at(-1)?.quota).toEqual(quota);
  });

  it("writes nothing when there is nothing to write", async () => {
    const result = await persistAcpTurnTranscript({
      body: "",
      turn: { thoughtText: "", outputText: "", toolCalls: [] },
      provider: "antigravity",
      model: "",
      sessionKey,
      agentId: "main",
      storePath,
      cwd: tempDir,
    });
    expect(result).toBeUndefined();
    expect(readMessages).toThrow();
  });
});

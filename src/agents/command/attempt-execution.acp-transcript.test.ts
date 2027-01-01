import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEntry } from "../../config/sessions/types.js";
import { persistAcpTurnTranscript } from "./attempt-execution.js";

describe("persistAcpTurnTranscript (the agent-command path)", () => {
  let tempDir = "";
  let storePath = "";
  let sessionStore: Record<string, SessionEntry>;
  const sessionKey = "agent:main:acp:cmd-1";

  function readMessages(): Array<Record<string, unknown>> {
    const store = JSON.parse(fs.readFileSync(storePath, "utf-8")) as Record<
      string,
      { sessionFile?: string }
    >;
    return fs
      .readFileSync(store[sessionKey]?.sessionFile ?? "", "utf-8")
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { message?: Record<string, unknown> }).message)
      .filter((message): message is Record<string, unknown> => message != null);
  }

  beforeEach(() => {
    tempDir = fs.mkdtempSync("/tmp/kaijibot-acp-cmd-transcript-");
    storePath = `${tempDir}/sessions.json`;
    sessionStore = {
      [sessionKey]: {
        sessionId: `sess-${randomUUID()}`,
        updatedAt: Date.now(),
        acp: {
          backend: "antigravity",
          agent: "main",
          runtimeSessionName: "antigravity:s1",
          mode: "persistent",
          state: "idle",
          lastActivityAt: Date.now(),
        },
      },
    };
    fs.writeFileSync(storePath, JSON.stringify(sessionStore), "utf-8");
  });
  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const persist = (overrides: Partial<Parameters<typeof persistAcpTurnTranscript>[0]>) =>
    persistAcpTurnTranscript({
      body: "list the files",
      finalText: "Two files.",
      sessionId: sessionStore[sessionKey]?.sessionId ?? "",
      sessionKey,
      sessionEntry: sessionStore[sessionKey],
      sessionStore,
      storePath,
      sessionAgentId: "main",
      sessionCwd: tempDir,
      ...overrides,
    });

  it("names the backend that answered as the provider, and no made-up model", async () => {
    await persist({});
    const [user, reply] = readMessages();
    expect(user?.content).toBe("list the files");
    expect(reply).toMatchObject({
      role: "assistant",
      provider: "antigravity",
      model: "unknown",
      content: [{ type: "text", text: "Two files." }],
    });
  });

  it("writes the work of a turn the caller kept, with the model it names", async () => {
    await persist({
      model: "gemini-3-pro",
      turn: {
        thoughtText: "Looking.",
        outputText: "Two files.",
        toolCalls: [
          {
            id: "t1",
            name: "Listing files",
            input: { path: "." },
            output: "a.txt\nb.txt",
            status: "completed",
          },
        ],
        used: 900,
        size: 100000,
        stopReason: "end_turn",
      },
    });
    const messages = readMessages();
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "assistant",
    ]);
    expect(messages[1]).toMatchObject({
      provider: "antigravity",
      model: "gemini-3-pro",
      stopReason: "toolUse",
      content: [
        { type: "thinking", thinking: "Looking." },
        { type: "toolCall", id: "t1", name: "Listing files", arguments: { path: "." } },
      ],
    });
    expect(messages[2]).toMatchObject({ toolCallId: "t1", isError: false });
    expect(messages[3]).toMatchObject({
      stopReason: "stop",
      model: "gemini-3-pro",
      usage: { input: 900, totalTokens: 900 },
    });
  });
});

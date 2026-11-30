import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Context } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUMMARIZATION_SYSTEM_PROMPT } from "../../agent-engine/compaction-utils.js";
import { SessionManager } from "../../agent-engine/session-store.js";
import { fakeAssistantMessage } from "../../agent-engine/test-helpers/fake-stream.js";
import type { AssistantMessage } from "../../agent-engine/types.js";
import {
  loadCompactHooksHarness,
  nativeCompactionHookMock,
  piCreateAgentSessionOnNativeLoop,
  resetCompactHooksHarnessMocks,
  resolveEmbeddedAgentStreamFnMock,
  resolveModelMock,
} from "./compact.hooks.harness.js";

/**
 * The compaction on KaijiBot's own loop (`agents.defaults.nativeLoop`): the
 * session that summarizes is the engine's, seeded from the session file the
 * way a run leaves it. The summary request is answered at the stream-function
 * seam the runner installs on every session.
 */

let compactEmbeddedPiSessionDirect: typeof import("./compact.js").compactEmbeddedPiSessionDirect;

const NATIVE_LOOP_CONFIG = { agents: { defaults: { nativeLoop: true } } } as never;
/** 400 characters, about 100 tokens: the two messages the compaction keeps. */
const RECENT_EXCHANGE_TEXT = "recent ".repeat(50);
const CUSTOM_INSTRUCTIONS = "focus on decisions";

let tmpDir = "";

/** A session file with three exchanges, as a run leaves it. The last exchange is the large one. */
function seedSessionFile(dir: string): { sessionFile: string; recentQuestionId: string } {
  const sessionFile = path.join(dir, "session.jsonl");
  const store = SessionManager.open(sessionFile, dir, dir);
  const assistant = (text: string, timestamp: number) => ({
    ...fakeAssistantMessage({ content: [{ type: "text", text }] }),
    timestamp,
  });
  store.appendMessage({
    role: "user",
    content: [{ type: "text", text: "first question" }],
    timestamp: 1,
  });
  store.appendMessage(assistant("first answer", 2));
  store.appendMessage({
    role: "user",
    content: [{ type: "text", text: "second question" }],
    timestamp: 3,
  });
  store.appendMessage(assistant("second answer", 4));
  const recentQuestionId = store.appendMessage({
    role: "user",
    content: [{ type: "text", text: RECENT_EXCHANGE_TEXT }],
    timestamp: 5,
  });
  store.appendMessage(assistant(RECENT_EXCHANGE_TEXT, 6));
  return { sessionFile, recentQuestionId };
}

type SummaryRequest = Pick<Context, "systemPrompt" | "messages">;
type SummaryReply = { text: string } | { error: string };

/** Answers each summary request with the next reply: a text, or a failed request. */
function answerSummaryRequests(replies: SummaryReply[]): SummaryRequest[] {
  const requests: SummaryRequest[] = [];
  const streamFn = vi.fn(async (_model: unknown, context: unknown) => {
    const request = context as SummaryRequest;
    requests.push(request);
    const reply: SummaryReply = replies[requests.length - 1] ?? { error: "no reply scripted" };
    const message: AssistantMessage =
      "text" in reply
        ? fakeAssistantMessage({ content: [{ type: "text", text: reply.text }] })
        : fakeAssistantMessage({ content: [], stopReason: "error", errorMessage: reply.error });
    return { result: async () => message };
  });
  resolveEmbeddedAgentStreamFnMock.mockReturnValue(streamFn);
  return requests;
}

function compactionParams(sessionFile: string) {
  return {
    sessionId: "session-native-1",
    sessionFile,
    workspaceDir: tmpDir,
    agentDir: tmpDir,
    config: NATIVE_LOOP_CONFIG,
    provider: "openai",
    model: "fake",
    customInstructions: CUSTOM_INSTRUCTIONS,
    trigger: "overflow" as const,
  };
}

const branchEntryTypes = (sessionFile: string): string[] =>
  SessionManager.open(sessionFile)
    .getBranch()
    .map((entry) => entry.type);

beforeAll(async () => {
  const loaded = await loadCompactHooksHarness({ nativeLoop: true });
  compactEmbeddedPiSessionDirect = loaded.compactEmbeddedPiSessionDirect;
});

beforeEach(async () => {
  resetCompactHooksHarnessMocks();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "compact-native-"));
  resolveModelMock.mockReturnValue({
    model: { provider: "openai", api: "responses", id: "fake", input: [] },
    error: null,
    authStorage: { setRuntimeApiKey: vi.fn() },
    // The summary request's credentials; the stream function is replaced below anyway
    modelRegistry: { getApiKeyAndHeaders: vi.fn(async () => ({ ok: false, error: "no key" })) },
  } as never);
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
  tmpDir = "";
});

afterAll(() => {
  resolveModelMock.mockReset();
});

describe("compactEmbeddedPiSessionDirect on the native loop", () => {
  it("summarizes the older exchanges on the engine's session and keeps the recent one", async () => {
    const { sessionFile, recentQuestionId } = seedSessionFile(tmpDir);
    const requests = answerSummaryRequests([{ text: "NATIVE SUMMARY" }]);

    const result = await compactEmbeddedPiSessionDirect(compactionParams(sessionFile));

    // Never pi's session; the safeguard is wired as the engine session's hook
    expect(piCreateAgentSessionOnNativeLoop).not.toHaveBeenCalled();
    expect(nativeCompactionHookMock).toHaveBeenCalledTimes(1);
    expect(nativeCompactionHookMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cfg: NATIVE_LOOP_CONFIG,
        provider: "openai",
        modelId: "fake",
      }),
    );
    // One summary request: the two older exchanges, with the instructions
    expect(requests).toHaveLength(1);
    expect(requests[0]?.systemPrompt).toBe(SUMMARIZATION_SYSTEM_PROMPT);
    const prompt = JSON.stringify(requests[0]?.messages[0]?.content);
    expect(prompt).toContain("first question");
    expect(prompt).toContain("second answer");
    expect(prompt).not.toContain(RECENT_EXCHANGE_TEXT);
    expect(prompt).toContain(`Additional focus: ${CUSTOM_INSTRUCTIONS}`);
    expect(result).toMatchObject({
      ok: true,
      compacted: true,
      result: {
        summary: expect.stringContaining("NATIVE SUMMARY"),
        firstKeptEntryId: recentQuestionId,
      },
    });
    // The session file: the engine session recorded its thinking level, then the compaction
    expect(branchEntryTypes(sessionFile)).toEqual([
      "message",
      "message",
      "message",
      "message",
      "message",
      "message",
      "thinking_level_change",
      "compaction",
    ]);
    const reopened = SessionManager.open(sessionFile);
    expect(reopened.getBranch().at(-1)).toMatchObject({
      type: "compaction",
      firstKeptEntryId: recentQuestionId,
      fromHook: false,
    });
    expect(reopened.buildSessionContext().messages.map((message) => message.role)).toEqual([
      "compactionSummary",
      "user",
      "assistant",
    ]);
  });

  it("reports a failed summary request and leaves the session file as it was", async () => {
    const { sessionFile } = seedSessionFile(tmpDir);
    answerSummaryRequests([{ error: "boom" }]);

    const result = await compactEmbeddedPiSessionDirect(compactionParams(sessionFile));

    expect(result).toMatchObject({
      ok: false,
      compacted: false,
      reason: expect.stringContaining("Summarization failed: boom"),
    });
    expect(branchEntryTypes(sessionFile)).toEqual([
      "message",
      "message",
      "message",
      "message",
      "message",
      "message",
      "thinking_level_change",
    ]);
    expect(piCreateAgentSessionOnNativeLoop).not.toHaveBeenCalled();
  });

  it("rebuilds the engine session for the retry on a fallback thinking level", async () => {
    const { sessionFile, recentQuestionId } = seedSessionFile(tmpDir);
    const requests = answerSummaryRequests([
      { error: "Reasoning is mandatory for this model" },
      { text: "RETRIED SUMMARY" },
    ]);

    const result = await compactEmbeddedPiSessionDirect(compactionParams(sessionFile));

    expect(requests).toHaveLength(2);
    expect(result).toMatchObject({
      ok: true,
      compacted: true,
      result: {
        summary: expect.stringContaining("RETRIED SUMMARY"),
        firstKeptEntryId: recentQuestionId,
      },
    });
    expect(nativeCompactionHookMock).toHaveBeenCalledTimes(2);
    expect(piCreateAgentSessionOnNativeLoop).not.toHaveBeenCalled();
  });

  it("compacts an empty conversation when nothing precedes what it keeps", async () => {
    // pi's own behavior (findings list F10), kept by the port: the precheck's
    // compactions of a session that has just been compacted summarize nothing
    const { sessionFile, recentQuestionId } = seedSessionFile(tmpDir);
    SessionManager.open(sessionFile, tmpDir, tmpDir).appendCompaction(
      "EARLIER SUMMARY",
      recentQuestionId,
      600,
    );
    const requests = answerSummaryRequests([{ text: "EMPTY SUMMARY" }]);

    const result = await compactEmbeddedPiSessionDirect(compactionParams(sessionFile));

    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0]?.messages[0]?.content)).toContain(
      "<conversation>\\n\\n</conversation>",
    );
    expect(result).toMatchObject({
      ok: true,
      compacted: true,
      result: { summary: expect.stringContaining("EMPTY SUMMARY") },
    });
  });

  it("turns a manual compaction into a true checkpoint of the session", async () => {
    // `/compact` (trigger "manual"): the boundary is hardened after the summary,
    // so a rebuilt context starts from the summary alone
    const { sessionFile } = seedSessionFile(tmpDir);
    answerSummaryRequests([{ text: "MANUAL SUMMARY" }]);

    const result = await compactEmbeddedPiSessionDirect({
      ...compactionParams(sessionFile),
      trigger: "manual",
    });

    const reopened = SessionManager.open(sessionFile);
    const leaf = reopened.getLeafEntry();
    expect(leaf?.type).toBe("compaction");
    expect(result).toMatchObject({
      ok: true,
      compacted: true,
      result: {
        summary: expect.stringContaining("MANUAL SUMMARY"),
        firstKeptEntryId: leaf?.id,
      },
    });
    expect(reopened.buildSessionContext().messages.map((message) => message.role)).toEqual([
      "compactionSummary",
    ]);
    expect(piCreateAgentSessionOnNativeLoop).not.toHaveBeenCalled();
  });
});

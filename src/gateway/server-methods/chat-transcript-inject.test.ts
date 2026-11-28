import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager as PiSessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendInjectedAssistantMessageToTranscript } from "./chat-transcript-inject.js";

// The gateway appends through the engine's session store. pi's SessionManager is
// the reference on both sides: it writes the transcript the store reads, and it
// reads back what the store wrote.

const assistantMessage = (text: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  provider: "test-provider",
  api: "openai-completions",
  model: "test-model",
  stopReason: "stop",
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  timestamp: 1,
});

let dir: string;
let transcriptPath: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "kaijibot-transcript-inject-"));
  transcriptPath = path.join(dir, "session.jsonl");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writePiTranscript(): PiSessionManager {
  const pi = PiSessionManager.open(transcriptPath);
  pi.appendMessage({ role: "user", content: "write a report", timestamp: 1 });
  pi.appendMessage(assistantMessage("First half."));
  return pi;
}

describe("appendInjectedAssistantMessageToTranscript", () => {
  it("attaches the injected message to the leaf of a transcript pi wrote", () => {
    const pi = writePiTranscript();
    const leafBefore = pi.getLeafId();

    const result = appendInjectedAssistantMessageToTranscript({
      transcriptPath,
      message: "Stopped by the operator.",
      now: 1_700_000_000_000,
    });

    expect(result.ok).toBe(true);
    const reread = PiSessionManager.open(transcriptPath);
    const entries = reread.getEntries();
    expect(entries.slice(0, 2)).toEqual(pi.getEntries());
    expect(entries.at(-1)).toMatchObject({
      type: "message",
      parentId: leafBefore,
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Stopped by the operator." }],
        provider: "kaijibot",
        model: "gateway-injected",
        stopReason: "stop",
        timestamp: 1_700_000_000_000,
      },
    });
    expect(reread.getLeafId()).toBe(result.messageId);
    expect(reread.buildSessionContext().messages.at(-1)).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "Stopped by the operator." }],
    });
  });

  it("keeps content blocks, labels the first text and marks aborts", () => {
    writePiTranscript();
    const audio = { type: "audio", data: "QUJD", mimeType: "audio/mpeg" };

    const result = appendInjectedAssistantMessageToTranscript({
      transcriptPath,
      message: "unused when content is given",
      label: "aborted",
      content: [{ type: "text", text: "Partial answer." }, audio],
      abortMeta: { aborted: true, origin: "rpc", runId: "run-1" },
      now: 5,
    });

    expect(result.ok).toBe(true);
    const leaf = PiSessionManager.open(transcriptPath).getLeafEntry();
    expect(leaf).toMatchObject({
      type: "message",
      message: {
        content: [{ type: "text", text: "[aborted]\n\nPartial answer." }, audio],
        provider: "kaijibot",
        timestamp: 5,
        kaijibotAbort: { aborted: true, origin: "rpc", runId: "run-1" },
      },
    });
  });
});

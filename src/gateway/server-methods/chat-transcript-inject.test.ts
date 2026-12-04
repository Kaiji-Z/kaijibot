import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../../agent-engine/session-store.js";
import { appendInjectedAssistantMessageToTranscript } from "./chat-transcript-inject.js";

// The gateway appends through the engine's session store. The same store
// writes the transcript here and reads back what the gateway appended. That
// pi reads the files this store writes identically is asserted once for the
// store itself (src/agent-engine/session-store.test.ts, against pi's class).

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

function writeTranscript(): SessionManager {
  const transcript = SessionManager.open(transcriptPath);
  transcript.appendMessage({ role: "user", content: "write a report", timestamp: 1 });
  transcript.appendMessage(assistantMessage("First half."));
  return transcript;
}

describe("appendInjectedAssistantMessageToTranscript", () => {
  it("attaches the injected message to the leaf of an existing transcript", () => {
    const transcript = writeTranscript();
    const leafBefore = transcript.getLeafId();

    const result = appendInjectedAssistantMessageToTranscript({
      transcriptPath,
      message: "Stopped by the operator.",
      now: 1_700_000_000_000,
    });

    expect(result.ok).toBe(true);
    const reread = SessionManager.open(transcriptPath);
    const entries = reread.getEntries();
    expect(entries.slice(0, 2)).toEqual(transcript.getEntries());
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
    writeTranscript();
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
    const leaf = SessionManager.open(transcriptPath).getLeafEntry();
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

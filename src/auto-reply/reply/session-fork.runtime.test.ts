import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager as PiSessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionEntry } from "../../config/sessions/types.js";
import { forkSessionFromParentRuntime } from "./session-fork.runtime.js";

// /new forks through the engine's session store. pi's SessionManager is the
// reference on both sides: it writes the parent the store reads, and it reads
// back the fork the store wrote.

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

const SESSION_ID = "parent-session";

let sessionsDir: string;
let parentFile: string;

beforeEach(() => {
  sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-session-fork-"));
  parentFile = path.join(sessionsDir, `${SESSION_ID}.jsonl`);
});

afterEach(() => {
  fs.rmSync(sessionsDir, { recursive: true, force: true });
});

function forkParent() {
  return forkSessionFromParentRuntime({
    parentEntry: { sessionId: SESSION_ID } as SessionEntry,
    agentId: "main",
    sessionsDir,
  });
}

describe("forkSessionFromParentRuntime", () => {
  it("branches a transcript pi wrote and leaves the parent untouched", () => {
    const parent = PiSessionManager.open(parentFile);
    parent.appendMessage({ role: "user", content: "first", timestamp: 1 });
    parent.appendMessage(assistantMessage("reply one"));
    parent.appendMessage({ role: "user", content: "second", timestamp: 2 });
    parent.appendMessage(assistantMessage("reply two"));
    const parentBefore = fs.readFileSync(parentFile, "utf8");

    const fork = forkParent();

    expect(fork?.sessionId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/u));
    const branched = PiSessionManager.open(fork?.sessionFile ?? path.join(sessionsDir, "missing"));
    expect(branched.getHeader()).toMatchObject({
      type: "session",
      version: 3,
      id: fork?.sessionId,
      parentSession: parentFile,
    });
    expect(branched.getEntries()).toEqual(parent.getEntries());
    expect(branched.buildSessionContext()).toEqual(parent.buildSessionContext());
    expect(fs.readFileSync(parentFile, "utf8")).toBe(parentBefore);
  });

  it("returns null when the parent transcript does not exist", () => {
    expect(forkParent()).toBeNull();
  });

  it("starts an empty fork that points at a parent without messages", () => {
    fs.writeFileSync(
      parentFile,
      `${JSON.stringify({
        type: "session",
        version: 3,
        id: SESSION_ID,
        timestamp: new Date().toISOString(),
        cwd: sessionsDir,
      })}\n`,
      "utf8",
    );

    const fork = forkParent();

    expect(fork?.sessionId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/u));
    const empty = PiSessionManager.open(fork?.sessionFile ?? path.join(sessionsDir, "missing"));
    expect(empty.getHeader()).toMatchObject({
      version: 3,
      id: fork?.sessionId,
      cwd: sessionsDir,
      parentSession: parentFile,
    });
    expect(empty.getEntries()).toEqual([]);
  });
});

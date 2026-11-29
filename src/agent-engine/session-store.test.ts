import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// pi's own store, for the two cross-read cases at the end of the file. The
// engine's tests take pi's classes from the pi path and nowhere else, so this
// directory names neither loop-layer package.
import { SessionManager as PiSessionManager } from "../agents/pi-embedded-runner/pi-reference.test-support.js";
import {
  CURRENT_SESSION_VERSION,
  assertValidSessionId,
  parseSessionEntries,
} from "./session-entries.js";
import { SessionManager } from "./session-store.js";
import { fakeAssistantMessage, FAKE_MODEL } from "./test-helpers/fake-stream.js";
import type { StorableMessage } from "./types.js";

const userMessage = (text: string): StorableMessage => ({
  role: "user",
  content: text,
  timestamp: 1,
});
const assistantMessage = (text: string): StorableMessage =>
  fakeAssistantMessage({ content: [{ type: "text", text }] });
const toolCallMessage = (toolCallId: string, name: string): AssistantMessage => ({
  ...fakeAssistantMessage({ content: [], stopReason: "toolUse" }),
  content: [{ type: "toolCall", id: toolCallId, name, arguments: { path: "alpha.txt" } }],
});
const toolResultMessage = (toolCallId: string, text: string): StorableMessage => ({
  role: "toolResult",
  toolCallId,
  toolName: "read",
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 1,
});

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "kaijibot-engine-store-"));
  file = path.join(dir, "session.jsonl");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const entryIds = (store: SessionManager): string[] => store.getEntries().map((entry) => entry.id);

describe("SessionManager (in memory)", () => {
  it("appends entries as a chain from the leaf and builds the context from them", () => {
    const store = SessionManager.inMemory("/tmp/workspace");
    const firstId = store.appendMessage(userMessage("first"));
    const secondId = store.appendMessage(assistantMessage("reply"));
    store.appendCustomMessageEntry("kaijibot.note", "a hidden note", false, { source: "test" });

    const entries = store.getEntries();
    expect(entries.map((entry) => [entry.id, entry.parentId])).toEqual([
      [firstId, null],
      [secondId, firstId],
      [entries[2]?.id, secondId],
    ]);
    expect(store.getLeafId()).toBe(entries[2]?.id);
    expect(store.getHeader()).toMatchObject({ type: "session", version: 3, cwd: "/tmp/workspace" });
    expect(store.getSessionFile()).toBeUndefined();
    expect(store.isPersisted()).toBe(false);

    const context = store.buildSessionContext();
    expect(context.messages).toEqual([
      userMessage("first"),
      assistantMessage("reply"),
      expect.objectContaining({
        role: "custom",
        customType: "kaijibot.note",
        content: "a hidden note",
      }),
    ]);
    expect(context.model).toEqual({ provider: FAKE_MODEL.provider, modelId: FAKE_MODEL.id });
  });

  it("generates uuidv7 session ids and short hex entry ids", () => {
    const store = SessionManager.inMemory();
    expect(store.getSessionId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    store.appendMessage(userMessage("hi"));
    expect(entryIds(store)).toEqual([expect.stringMatching(/^[0-9a-f]{8}$/u)]);
    expect(new Set([SessionManager.inMemory().getSessionId(), store.getSessionId()]).size).toBe(2);
  });

  it("validates explicit session ids", () => {
    expect(() => assertValidSessionId("parity-session-0001")).not.toThrow();
    for (const invalid of ["", "-leading", "trailing-", "has space", "has/slash"]) {
      expect(() => assertValidSessionId(invalid), invalid).toThrow(/Session id must be non-empty/u);
    }
  });

  it("branching moves the leaf; the context follows the new branch", () => {
    const store = SessionManager.inMemory();
    store.appendMessage(userMessage("first"));
    const firstReply = store.appendMessage(assistantMessage("reply one"));
    store.appendMessage(userMessage("second"));
    store.appendMessage(assistantMessage("reply two"));

    store.branch(firstReply);
    store.appendMessage(userMessage("other second"));

    expect(store.buildSessionContext().messages).toEqual([
      userMessage("first"),
      assistantMessage("reply one"),
      userMessage("other second"),
    ]);
    const tree = store.getTree();
    expect(tree).toHaveLength(1);
    expect(tree[0]?.entry.id).toBe(entryIds(store)[0]);
    expect(tree[0]?.children).toHaveLength(1);
    expect(tree[0]?.children[0]?.children.map((node) => node.entry.id)).toEqual([
      entryIds(store)[2],
      entryIds(store)[4],
    ]);
    expect(store.getChildren(firstReply)).toHaveLength(2);
    expect(() => store.branch("missing")).toThrow(/Entry missing not found/u);
  });

  it("a compaction entry scopes the context to the summary and the kept messages", () => {
    const store = SessionManager.inMemory();
    for (const text of ["one", "two", "three"]) {
      store.appendMessage(userMessage(`question ${text}`));
      store.appendMessage(assistantMessage(`answer ${text}`));
    }
    const keptId = entryIds(store)[4] ?? "";
    expect(keptId).not.toBe("");
    store.appendCompaction("summary of one and two", keptId, 900, {
      readFiles: [],
      modifiedFiles: [],
    });
    store.appendMessage(userMessage("question four"));

    const messages = store.buildSessionContext().messages;
    expect(messages.map((message) => message.role)).toEqual([
      "compactionSummary",
      "user",
      "assistant",
      "user",
    ]);
    expect(messages[0]).toMatchObject({
      role: "compactionSummary",
      summary: "summary of one and two",
      tokensBefore: 900,
    });
    expect(messages.slice(1)).toEqual([
      userMessage("question three"),
      assistantMessage("answer three"),
      userMessage("question four"),
    ]);
  });

  it("labels and session info ride along as entries", () => {
    const store = SessionManager.inMemory();
    const target = store.appendMessage(userMessage("hi"));
    store.appendLabelChange(target, "bookmark");
    store.appendSessionInfo("  named session  ");
    expect(store.getLabel(target)).toBe("bookmark");
    expect(store.getSessionName()).toBe("named session");
    store.appendLabelChange(target, "");
    expect(store.getLabel(target)).toBeUndefined();
  });
});

describe("SessionManager (persisted)", () => {
  it("creates the file only once an assistant message exists, then appends", () => {
    const store = SessionManager.open(file);
    expect(store.getSessionFile()).toBe(file);
    store.appendMessage(userMessage("first"));
    expect(existsSync(file)).toBe(false);
    store.appendThinkingLevelChange("off");

    store.appendMessage(assistantMessage("reply"));
    expect(existsSync(file)).toBe(true);
    expect(parseSessionEntries(readFileSync(file, "utf8")).map((entry) => entry.type)).toEqual([
      "session",
      "message",
      "thinking_level_change",
      "message",
    ]);

    store.appendMessage(userMessage("second"));
    const lines = readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(5);
    expect(JSON.parse(lines[4] ?? "{}")).toMatchObject({
      type: "message",
      message: { role: "user" },
    });
  });

  it("reopens a session and continues it at the leaf", () => {
    const store = SessionManager.open(file);
    store.appendMessage(userMessage("first"));
    store.appendMessage(assistantMessage("reply"));
    const ids = entryIds(store);

    const reopened = SessionManager.open(file);
    expect(entryIds(reopened)).toEqual(ids);
    expect(reopened.buildSessionContext().messages).toEqual([
      userMessage("first"),
      assistantMessage("reply"),
    ]);
    expect(reopened.getSessionId()).toBe(store.getSessionId());
    reopened.appendMessage(userMessage("second"));
    expect(parseSessionEntries(readFileSync(file, "utf8"))).toHaveLength(4);
  });

  it("records the requested id and session directory of a new session", () => {
    const store = SessionManager.open(file);
    expect(store.getSessionId()).toMatch(/^[0-9a-f-]{36}$/u);
    expect(store.getSessionDir()).toBe(dir);
    expect(store.getCwd()).toBe(process.cwd());
  });

  it("leaves a refused turn without a file and keeps its entries for the next one", () => {
    const store = SessionManager.open(file);
    store.appendMessage(userMessage("refused"));
    expect(existsSync(file)).toBe(false);
    store.appendMessage(assistantMessage("later reply"));
    expect(parseSessionEntries(readFileSync(file, "utf8")).map((entry) => entry.type)).toEqual([
      "session",
      "message",
      "message",
    ]);
  });

  it("starts over on an existing file without a valid header", () => {
    writeFileSync(file, "not json\n{}\n");
    const store = SessionManager.open(file);
    expect(store.getEntries()).toEqual([]);
    expect(parseSessionEntries(readFileSync(file, "utf8"))).toHaveLength(1);
    expect(store.getSessionId()).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it("replaces an empty file the caller left on purpose instead of failing with EEXIST", () => {
    const store = SessionManager.open(file);
    writeFileSync(file, "");
    // The runner restarts a session on the same path like this (session-manager-init.ts).
    store.flushed = false;

    store.appendMessage(userMessage("first"));
    expect(() => store.appendMessage(assistantMessage("reply"))).not.toThrow();

    const entries = parseSessionEntries(readFileSync(file, "utf8"));
    expect(entries.map((entry) => entry.type)).toEqual(["session", "message", "message"]);
  });

  it("still refuses to overwrite a non-empty file it never loaded", () => {
    const store = SessionManager.open(file);
    const foreign = `${JSON.stringify({ type: "session", version: 3, id: "someone-else" })}\n`;
    writeFileSync(file, foreign);

    store.appendMessage(userMessage("first"));
    let thrown: unknown;
    try {
      store.appendMessage(assistantMessage("reply"));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "EEXIST" });
    expect(readFileSync(file, "utf8")).toBe(foreign);
  });

  it("migrates v1 and v2 files when they are opened", () => {
    const v1 = [
      JSON.stringify({ type: "session", version: 1, id: "legacy", timestamp: "t", cwd: "/w" }),
      JSON.stringify({ type: "message", message: userMessage("first") }),
      JSON.stringify({ type: "message", message: assistantMessage("reply") }),
    ].join("\n");
    writeFileSync(file, `${v1}\n`);
    const v1Store = SessionManager.open(file);
    expect(v1Store.getHeader()).toMatchObject({ version: CURRENT_SESSION_VERSION, id: "legacy" });
    expect(v1Store.getEntries().map((entry) => entry.parentId)).toEqual([
      null,
      v1Store.getEntries()[0]?.id,
    ]);
    expect(v1Store.buildSessionContext().messages).toEqual([
      userMessage("first"),
      assistantMessage("reply"),
    ]);
    expect(parseSessionEntries(readFileSync(file, "utf8"))[0]).toMatchObject({ version: 3 });

    const v2 = [
      JSON.stringify({ type: "session", version: 2, id: "legacy2", timestamp: "t", cwd: "/w" }),
      JSON.stringify({
        type: "message",
        id: "aaaa1111",
        parentId: null,
        message: { role: "hookMessage", customType: "old", content: "note", timestamp: 1 },
      }),
    ].join("\n");
    writeFileSync(file, `${v2}\n`);
    const v2Store = SessionManager.open(file);
    expect(v2Store.buildSessionContext().messages).toEqual([
      expect.objectContaining({ role: "custom", customType: "old", content: "note" }),
    ]);
  });

  it("writes files pi's SessionManager reads back identically", () => {
    const store = SessionManager.open(file);
    store.appendMessage(userMessage("read alpha"));
    store.appendMessage(toolCallMessage("call_alpha", "read"));
    store.appendMessage(toolResultMessage("call_alpha", "PARITY-ALPHA\n"));
    store.appendMessage(assistantMessage("the marker"));
    store.appendCustomMessageEntry("kaijibot.sessions_yield", "waiting", false, { source: "test" });
    store.appendCustomEntry("model-snapshot", { model: FAKE_MODEL.id });

    const pi = PiSessionManager.open(file);
    expect(pi.getSessionId()).toBe(store.getSessionId());
    expect(pi.getHeader()).toEqual(store.getHeader());
    expect(pi.getLeafId()).toBe(store.getLeafId());
    expect(pi.getEntries()).toEqual(store.getEntries());
    expect(pi.buildSessionContext()).toEqual(store.buildSessionContext());
  });

  it("reads files pi's SessionManager wrote identically", () => {
    const pi = PiSessionManager.open(file);
    pi.appendMessage(userMessage("read alpha"));
    pi.appendMessage(toolCallMessage("call_alpha", "read"));
    pi.appendMessage(toolResultMessage("call_alpha", "PARITY-ALPHA\n"));
    pi.appendMessage(assistantMessage("the marker"));
    pi.appendCustomMessageEntry("kaijibot.sessions_yield", "waiting", false, { source: "test" });
    pi.appendCompaction("summary", pi.getEntries()[0]?.id ?? "", 10);
    pi.appendMessage(userMessage("after compaction"));

    const store = SessionManager.open(file);
    expect(store.getEntries()).toEqual(pi.getEntries());
    expect(store.getHeader()).toEqual(pi.getHeader());
    expect(store.getLeafId()).toBe(pi.getLeafId());
    expect(store.buildSessionContext()).toEqual(pi.buildSessionContext());
    expect(store.getTree()).toEqual(pi.getTree());
  });

  it("forks a session under a new id with the full history", () => {
    const store = SessionManager.open(file);
    store.appendMessage(userMessage("first"));
    store.appendMessage(assistantMessage("reply"));
    const sourceId = store.getSessionId();

    const fork = SessionManager.forkFrom(file, "/tmp/other-workspace", dir, { id: "forked" });
    expect(fork.getSessionId()).toBe("forked");
    expect(sourceId).not.toBe("forked");
    expect(fork.getHeader()).toMatchObject({ cwd: "/tmp/other-workspace", parentSession: file });
    expect(fork.getEntries()).toEqual(store.getEntries());
    expect(fork.buildSessionContext().messages).toEqual(store.buildSessionContext().messages);
    expect(() => SessionManager.forkFrom(path.join(dir, "missing.jsonl"), "/tmp/w", dir)).toThrow(
      /Cannot fork/u,
    );
  });

  it("createBranchedSession writes only the path to a leaf under a new id", () => {
    const store = SessionManager.open(file);
    store.appendMessage(userMessage("first"));
    const firstReply = store.appendMessage(assistantMessage("reply one"));
    store.appendMessage(userMessage("second"));
    store.appendMessage(assistantMessage("reply two"));

    const sourceId = store.getSessionId();

    const branchedFile = store.createBranchedSession(firstReply);
    expect(branchedFile).toBeDefined();
    // The store switches to the branched session in place; the old file keeps everything.
    expect(store.getSessionId()).not.toBe(sourceId);
    const branched = SessionManager.open(branchedFile ?? "");
    expect(branched.getSessionId()).toBe(store.getSessionId());
    expect(branched.buildSessionContext().messages).toEqual([
      userMessage("first"),
      assistantMessage("reply one"),
    ]);
    // Header plus the four messages of the original session.
    expect(parseSessionEntries(readFileSync(file, "utf8"))).toHaveLength(5);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readTurnMetrics, textOfContent } from "./metrics.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function transcript(...lines: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-metrics-"));
  dirs.push(dir);
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

function entry(message: Record<string, unknown>, timestamp = "2026-12-02T00:00:00.000Z"): string {
  return JSON.stringify({ type: "message", timestamp, message });
}

const usage = (input: number, cacheRead: number) => ({
  input,
  output: 20,
  cacheRead,
  cacheWrite: 0,
  totalTokens: input + cacheRead + 20,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
});

function assistant(over: Record<string, unknown> = {}): string {
  return entry({
    role: "assistant",
    content: [{ type: "text", text: "OK" }],
    timestamp: 1_796_104_668_000,
    usage: usage(100, 900),
    stopReason: "stop",
    ...over,
  });
}

function toolResult(toolName: string, text: string, isError = false): string {
  return entry({
    role: "toolResult",
    toolCallId: "c1",
    toolName,
    content: [{ type: "text", text }],
    isError,
    timestamp: 1_796_104_669_000,
  });
}

const user = (text: string): string =>
  entry({ role: "user", content: text, timestamp: 1_796_104_667_000 });

describe("readTurnMetrics", () => {
  it("returns no turn without a user message", () => {
    expect(readTurnMetrics(transcript(assistant()))).toEqual([]);
  });

  it("splits the transcript into turns at the user messages", () => {
    const turns = readTurnMetrics(transcript(user("a"), assistant(), user("b"), assistant()));
    expect(turns.map((turn) => turn.modelCalls)).toEqual([1, 1]);
    expect(turns[1]?.userAt).toBe(1_796_104_667_000);
  });

  it("sums the usage of a turn; uncached input is `usage.input`", () => {
    const turns = readTurnMetrics(
      transcript(
        user("a"),
        assistant(),
        toolResult("read", "x".repeat(30)),
        assistant({ usage: usage(50, 1000) }),
      ),
    );
    expect(turns[0]).toMatchObject({
      modelCalls: 2,
      toolCalls: 1,
      toolErrors: 0,
      uncachedInputTokens: 150,
      cachedInputTokens: 1900,
      outputTokens: 40,
      costUsd: 0.002,
      firstCallUncachedTokens: 100,
      calls: [
        { uncached: 100, cached: 900, output: 20 },
        { uncached: 50, cached: 1000, output: 20 },
      ],
    });
  });

  it("counts result characters per tool and lists the tools in first-use order", () => {
    const turns = readTurnMetrics(
      transcript(
        user("a"),
        assistant({ content: [{ type: "toolCall", id: "c1", name: "web_fetch" }] }),
        toolResult("web_fetch", "abcd"),
        assistant({ content: [{ type: "toolCall", id: "c2", name: "read" }] }),
        toolResult("read", "ab", true),
        toolResult("web_fetch", "abc"),
      ),
    );
    expect(turns[0]?.toolChars).toEqual({ web_fetch: 7, read: 2 });
    expect(turns[0]?.toolsUsed).toEqual(["web_fetch", "read"]);
    expect(turns[0]?.toolErrors).toBe(1);
  });

  it("keeps the last assistant text that said something as the final reply", () => {
    const turns = readTurnMetrics(
      transcript(
        user("a"),
        assistant({ content: [{ type: "text", text: "" }] }),
        assistant({ content: [{ type: "text", text: "  final answer  " }] }),
      ),
    );
    expect(turns[0]?.finalText).toBe("final answer");
  });

  it("collects the stage timings of the model calls that carry them", () => {
    const turns = readTurnMetrics(
      transcript(
        user("a"),
        assistant({ timing: { prepMs: 12, ttftMs: null, durationMs: 800 } }),
        assistant({ timing: { prepMs: 3, ttftMs: 200, durationMs: 500 } }),
      ),
    );
    expect(turns[0]?.prepMs).toEqual([12, 3]);
    expect(turns[0]?.requestMs).toEqual([800, 500]);
    expect(turns[0]?.firstRequestAt).toBe(1_796_104_668_000);
  });

  it("treats a missing usage as zeros", () => {
    const turns = readTurnMetrics(
      transcript(user("a"), entry({ role: "assistant", content: [], timestamp: 1 })),
    );
    expect(turns[0]).toMatchObject({
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      costUsd: 0,
      firstCallUncachedTokens: 0,
    });
  });

  it("skips lines that are not message entries", () => {
    const header = JSON.stringify({ type: "session", version: 3 });
    const turns = readTurnMetrics(transcript(header, user("a"), assistant()));
    expect(turns).toHaveLength(1);
  });
});

describe("textOfContent", () => {
  it("reads a string content, text items, and nothing else", () => {
    expect(textOfContent("plain")).toBe("plain");
    expect(
      textOfContent([
        { type: "text", text: "a" },
        { type: "image", data: "x" },
        { type: "text", text: "b" },
      ]),
    ).toBe("a\nb");
    expect(textOfContent(undefined)).toBe("");
  });
});

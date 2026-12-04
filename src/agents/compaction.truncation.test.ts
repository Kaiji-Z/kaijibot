import type { UserMessage } from "@earendil-works/pi-ai/compat";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateSummary as engineGenerateSummary,
  SummaryIncompleteError,
} from "../agent-engine/compaction.js";
import type { ExtensionContext } from "../agent-engine/extensions.js";
import type { AgentMessage } from "../agent-engine/types.js";
import type { CompactionGenerateSummary } from "./compaction.js";

// The runner's own summary request goes through the engine's `generateSummary`;
// it is replaced so that no request leaves the process.
vi.mock("../agent-engine/compaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent-engine/compaction.js")>();
  return { ...actual, generateSummary: vi.fn() };
});

const { summarizeWithFallback } = await import("./compaction.js");

const testModel = {
  id: "test",
  name: "test",
  contextWindow: 200_000,
  contextTokens: 200_000,
  maxTokens: 8192,
} as unknown as NonNullable<ExtensionContext["model"]>;

const msg = (n: number): UserMessage => ({ role: "user", content: `message ${n}`, timestamp: n });
const textOf = (message: AgentMessage): string =>
  String((message as { content?: unknown }).content);
/** What the engine throws for a summary the model cut off at its output limit. */
const cutOff = (): SummaryIncompleteError =>
  new SummaryIncompleteError("output-cap", "Summarization", 16_384);

describe("summarizeWithFallback with a summary the model cut off", () => {
  const generateSummary = vi.fn<CompactionGenerateSummary>();
  const run = (messages: AgentMessage[]) =>
    summarizeWithFallback({
      messages,
      model: testModel,
      apiKey: "test-key", // pragma: allowlist secret
      signal: new AbortController().signal,
      reserveTokens: 16_384,
      maxChunkTokens: 50_000,
      contextWindow: 200_000,
      generateSummary,
    });
  /** The size of every chunk the summary request was asked for, in order. */
  const chunkSizes = () => generateSummary.mock.calls.map(([messages]) => messages.length);

  beforeEach(() => {
    generateSummary.mockReset();
    vi.mocked(engineGenerateSummary).mockReset();
  });

  it("summarizes a chunk that was cut off in two halves, the second continuing the first", async () => {
    // Anything longer than two messages is cut off.
    generateSummary.mockImplementation(async (messages) => {
      if (messages.length > 2) {
        throw cutOff();
      }
      return `summary of ${messages.map(textOf).join("+")}`;
    });

    const result = await run([msg(1), msg(2), msg(3), msg(4)]);

    // The whole chunk once (a cut-off request is not repeated), then its halves
    expect(chunkSizes()).toEqual([4, 2, 2]);
    expect(result).toBe("summary of message 3+message 4");
    // The second half updates what the first one wrote
    expect(generateSummary.mock.calls[2]?.[3]).toBe("summary of message 1+message 2");
  });

  it("keeps halving while a part is still cut off, down to single messages", async () => {
    generateSummary.mockImplementation(async (messages) => {
      if (messages.length > 1) {
        throw cutOff();
      }
      return `summary of ${textOf(messages[0] as AgentMessage)}`;
    });

    const result = await run([msg(1), msg(2), msg(3), msg(4)]);

    expect(chunkSizes()).toEqual([4, 2, 1, 1, 2, 1, 1]);
    expect(result).toBe("summary of message 4");
  });

  it("says so in the summary when a message is still cut off on its own, instead of dropping it silently", async () => {
    // Everything summarizes, except whatever contains the second message.
    generateSummary.mockImplementation(async (messages) => {
      if (messages.some((message) => textOf(message) === "message 2")) {
        throw cutOff();
      }
      return `summary of ${messages.map(textOf).join("+")}`;
    });

    const result = await run([msg(1), msg(2)]);

    // The whole chunk, then the two halves; the second is one message, and is
    // asked for once more only as that single message.
    expect(chunkSizes()).toEqual([2, 1, 1]);
    expect(result).toMatch(
      /^summary of message 1\n\n\[user message \(~\d+ tokens\) omitted from summary: the model cut its summary off at the output cap\]$/u,
    );
  });

  it("still retries an ordinary failure three times before giving up", async () => {
    generateSummary.mockRejectedValue(new Error("boom"));

    const result = await run([msg(1)]);

    expect(generateSummary).toHaveBeenCalledTimes(3);
    expect(result).toContain("Summary unavailable due to size limits");
  });

  it("tells the engine to refuse a cut-off summary when the guard is on", async () => {
    vi.mocked(engineGenerateSummary).mockResolvedValue("ENGINE SUMMARY");

    const result = await summarizeWithFallback({
      messages: [msg(1)],
      model: testModel,
      apiKey: "test-key", // pragma: allowlist secret
      signal: new AbortController().signal,
      reserveTokens: 16_384,
      maxChunkTokens: 50_000,
      contextWindow: 200_000,
      summaryTruncationGuard: true,
    });

    expect(result).toBe("ENGINE SUMMARY");
    expect(vi.mocked(engineGenerateSummary)).toHaveBeenCalledWith(
      [msg(1)],
      expect.objectContaining({ summaryTruncationGuard: true }),
      expect.any(String),
      undefined,
    );
  });

  it("tells the engine to use a cut-off summary as it came when the guard is off or unset", async () => {
    vi.mocked(engineGenerateSummary).mockResolvedValue("ENGINE SUMMARY");
    const base = {
      model: testModel,
      apiKey: "test-key", // pragma: allowlist secret
      signal: new AbortController().signal,
      reserveTokens: 16_384,
      maxChunkTokens: 50_000,
      contextWindow: 200_000,
    };

    await summarizeWithFallback({ ...base, messages: [msg(1)], summaryTruncationGuard: false });
    await summarizeWithFallback({ ...base, messages: [msg(1)] });

    const guards = vi
      .mocked(engineGenerateSummary)
      .mock.calls.map(([, request]) => request.summaryTruncationGuard);
    expect(guards).toEqual([false, false]);
  });
});

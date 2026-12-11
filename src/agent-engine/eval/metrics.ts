/**
 * Per-turn measurements from a session transcript. The transcript is the JSONL
 * v3 session file the gateway writes, so the numbers do not depend on gateway
 * events: a turn runs from one user message to the next.
 *
 * `usage.input` is what pi-ai bills at full price: the provider's prompt tokens
 * minus the cached ones (`cacheRead`), so "uncached input" is its sum.
 */

import fs from "node:fs";

/** What one model request was billed: the same three numbers as the turn's sums. */
export type CallUsage = {
  uncached: number;
  cached: number;
  output: number;
};

export type TurnMetrics = {
  /** Assistant messages: one model request each. */
  modelCalls: number;
  /** Per model request, in order. */
  calls: CallUsage[];
  /** Tool results: one per executed tool call. */
  toolCalls: number;
  toolErrors: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** Reasoning tokens summed over the turn's model calls (0 when absent). */
  reasoningTokens: number;
  costUsd: number;
  /** Result text characters per tool name. */
  toolChars: Record<string, number>;
  /** Tool names used, in first-use order. */
  toolsUsed: string[];
  /** Text of the last assistant message of the turn that said something. */
  finalText: string;
  /** `usage.input` of the turn's first model request; null without a request. */
  firstCallUncachedTokens: number | null;
  /** Per model call, when the gateway recorded stage timings: else empty. */
  prepMs: number[];
  requestMs: number[];
  /** Epoch ms of the turn's user message and of its first model request. */
  userAt: number | null;
  firstRequestAt: number | null;
};

export const EMPTY_TURN_METRICS: TurnMetrics = {
  modelCalls: 0,
  calls: [],
  toolCalls: 0,
  toolErrors: 0,
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  costUsd: 0,
  toolChars: {},
  toolsUsed: [],
  finalText: "",
  firstCallUncachedTokens: null,
  prepMs: [],
  requestMs: [],
  userAt: null,
  firstRequestAt: null,
};

type Entry = {
  role: string | null;
  createdAt: number | null;
  message: Record<string, unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function readEntries(file: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      continue;
    }
    if (!isRecord(parsed) || !isRecord(parsed.message)) {
      continue;
    }
    const message = parsed.message;
    entries.push({
      role: typeof message.role === "string" ? message.role : null,
      createdAt: readTime(message.timestamp) ?? readTime(parsed.timestamp),
      message,
    });
  }
  return entries;
}

/** Text items of a message's content; a plain string content is that text. */
export function textOfContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const item of content) {
    if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
      parts.push(item.text);
    }
  }
  return parts.join("\n");
}

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function emptyTurn(): TurnMetrics {
  return {
    ...EMPTY_TURN_METRICS,
    calls: [],
    toolChars: {},
    toolsUsed: [],
    prepMs: [],
    requestMs: [],
  };
}

/** Every turn of the transcript, in order; entries before the first user message are ignored. */
export function readTurnMetrics(file: string): TurnMetrics[] {
  const turns: TurnMetrics[] = [];
  let turn: TurnMetrics | null = null;
  for (const entry of readEntries(file)) {
    if (entry.role === "user") {
      turn = emptyTurn();
      turn.userAt = entry.createdAt;
      turns.push(turn);
      continue;
    }
    if (turn === null) {
      continue;
    }
    if (entry.role === "assistant") {
      turn.modelCalls += 1;
      const usage = isRecord(entry.message.usage) ? entry.message.usage : {};
      const uncached = numberOf(usage.input);
      const cached = numberOf(usage.cacheRead);
      const output = numberOf(usage.output);
      turn.calls.push({ uncached, cached, output });
      if (turn.firstCallUncachedTokens === null) {
        turn.firstCallUncachedTokens = uncached;
        turn.firstRequestAt = entry.createdAt;
      }
      turn.uncachedInputTokens += uncached;
      turn.cachedInputTokens += cached;
      turn.outputTokens += output;
      // Reasoning tokens (`usage.reasoning`) — the A/B auto-thinking metric.
      turn.reasoningTokens += numberOf(usage.reasoning);
      const cost = isRecord(usage.cost) ? numberOf(usage.cost.total) : 0;
      turn.costUsd += cost;
      const timing = isRecord(entry.message.timing) ? entry.message.timing : null;
      if (timing !== null) {
        turn.prepMs.push(numberOf(timing.prepMs));
        turn.requestMs.push(numberOf(timing.durationMs));
      }
      const text = textOfContent(entry.message.content).trim();
      if (text !== "") {
        turn.finalText = text;
      }
      continue;
    }
    if (entry.role === "toolResult") {
      turn.toolCalls += 1;
      if (entry.message.isError === true) {
        turn.toolErrors += 1;
      }
      const toolName =
        typeof entry.message.toolName === "string" ? entry.message.toolName : "unknown";
      const chars = textOfContent(entry.message.content).length;
      turn.toolChars[toolName] = (turn.toolChars[toolName] ?? 0) + chars;
      if (!turn.toolsUsed.includes(toolName)) {
        turn.toolsUsed.push(toolName);
      }
    }
  }
  return turns;
}

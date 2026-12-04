import type { AssistantMessage, Context, Model, TextContent } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { runAgentLoop } from "./loop.js";
import type { AgentLoopConfig, AgentMessage, AgentTool, StreamFn } from "./types.js";

const FAKE_MODEL = {
  id: "fake-model",
  name: "Fake",
  api: "openai-completions",
  provider: "fake",
  baseUrl: "http://127.0.0.1/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4096,
} as unknown as Model<"openai-completions">;

function makeEchoTool(): AgentTool {
  return {
    name: "ping",
    label: "Ping",
    description: "Returns pong",
    parameters: Type.Object({ n: Type.Number() }),
    execute: async (_id, params) => ({
      content: [{ type: "text", text: `pong:${(params as { n: number }).n}` }],
      details: {},
    }),
  };
}

function makeFakeStreamEvent(message: AssistantMessage) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: "start" as const, partial: message };
      yield { type: "done" as const, reason: message.stopReason, message };
    },
    result: async () => message,
  };
}

function makeToolCallMessage(step: number): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id: `call_${step}`, name: "ping", arguments: { n: step } }],
    api: FAKE_MODEL.api,
    provider: FAKE_MODEL.provider,
    model: FAKE_MODEL.id,
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: Date.now(),
  };
}

function makeDoneMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: FAKE_MODEL.api,
    provider: FAKE_MODEL.provider,
    model: FAKE_MODEL.id,
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

function messageText(message: AgentMessage): string {
  if (!("content" in message)) {
    return "";
  }
  const content = message.content;
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("");
}

describe("stepBudget", () => {
  it("injects a wrap-up reminder at soft=3 and stops with an explanation at hard=5", async () => {
    const seenContexts: AgentMessage[][] = [];
    let calls = 0;

    const streamFn: StreamFn = (_model, context: Context) => {
      calls += 1;
      seenContexts.push([...(context.messages as unknown as AgentMessage[])]);
      return makeFakeStreamEvent(makeToolCallMessage(calls)) as unknown as ReturnType<StreamFn>;
    };

    const config: AgentLoopConfig = {
      model: FAKE_MODEL,
      stepBudget: { soft: 3, hard: 5 },
      convertToLlm: (msgs) => msgs as unknown as Context["messages"],
    };

    const prompt: AgentMessage = {
      role: "user",
      content: [{ type: "text", text: "keep going forever" }],
      timestamp: Date.now(),
    };

    const result = await runAgentLoop(
      [prompt],
      { systemPrompt: "test", messages: [], tools: [makeEchoTool()] },
      config,
      async () => {},
      undefined,
      streamFn,
    );

    // Exactly 5 model calls before hard stop
    expect(calls).toBe(5);

    // Calls 1..3 see no reminder; call 4 (after soft=3 completed) sees the reminder once
    const hasReminder = (msgs: AgentMessage[]) =>
      msgs.some((m) => m.role === "user" && messageText(m).includes("Step budget reminder: 3/5"));
    expect(hasReminder(seenContexts[0]!)).toBe(false);
    expect(hasReminder(seenContexts[1]!)).toBe(false);
    expect(hasReminder(seenContexts[2]!)).toBe(false);
    expect(hasReminder(seenContexts[3]!)).toBe(true);
    expect(hasReminder(seenContexts[4]!)).toBe(true);

    // Reminder was injected only once
    const reminderCount = result.filter(
      (m) => m.role === "user" && messageText(m).includes("Step budget reminder:"),
    ).length;
    expect(reminderCount).toBe(1);

    // Final message is a synthetic assistant message explaining the stop and unfinished work
    const last = result[result.length - 1]!;
    expect(last.role).toBe("assistant");
    expect(messageText(last)).toContain("5/5");
    expect(messageText(last)).toContain("unfinished");
  });

  it("does not interfere when stepBudget is unset", async () => {
    let calls = 0;
    const streamFn: StreamFn = () => {
      calls += 1;
      const msg = calls < 7 ? makeToolCallMessage(calls) : makeDoneMessage("finished naturally");
      return makeFakeStreamEvent(msg) as unknown as ReturnType<StreamFn>;
    };

    const result = await runAgentLoop(
      [{ role: "user", content: [{ type: "text", text: "go" }], timestamp: Date.now() }],
      { systemPrompt: "test", messages: [], tools: [makeEchoTool()] },
      {
        model: FAKE_MODEL,
        convertToLlm: (msgs) => msgs as unknown as Context["messages"],
      },
      async () => {},
      undefined,
      streamFn,
    );

    expect(calls).toBe(7);
    expect(messageText(result[result.length - 1]!)).toBe("finished naturally");
  });

  it("lowers reasoning effort to low on step >= 2 when routineStepsLowEffort is enabled", async () => {
    const seenReasoning: Array<string | undefined> = [];
    let calls = 0;
    const streamFn: StreamFn = (_model, _context, options) => {
      calls += 1;
      seenReasoning.push(options?.reasoning);
      const msg = calls < 3 ? makeToolCallMessage(calls) : makeDoneMessage("done");
      return makeFakeStreamEvent(msg) as unknown as ReturnType<StreamFn>;
    };

    await runAgentLoop(
      [{ role: "user", content: [{ type: "text", text: "go" }], timestamp: Date.now() }],
      { systemPrompt: "test", messages: [], tools: [makeEchoTool()] },
      {
        model: FAKE_MODEL,
        reasoning: "high",
        routineStepsLowEffort: true,
        convertToLlm: (msgs) => msgs as unknown as Context["messages"],
      },
      async () => {},
      undefined,
      streamFn,
    );

    expect(seenReasoning).toEqual(["high", "low", "low"]);
  });
});

import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type SimpleStreamOptions,
  type ToolCall,
  type Usage,
} from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import type { AgentTool, AgentToolResult, StreamFn } from "../types.js";

/** A model description for engine tests; requests never leave the process. */
export const FAKE_MODEL: Model<Api> = {
  id: "fake-model",
  name: "Fake model",
  api: "openai-completions",
  provider: "fake",
  baseUrl: "http://fake.invalid",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4096,
};

const ZERO_COST: Usage["cost"] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

export function fakeUsage(input: number, output: number): Usage {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: ZERO_COST,
  };
}

export function fakeAssistantMessage(params: {
  content: AssistantMessage["content"];
  stopReason?: AssistantMessage["stopReason"];
  errorMessage?: string;
  usage?: Usage;
}): AssistantMessage {
  return {
    role: "assistant",
    content: params.content,
    api: FAKE_MODEL.api,
    provider: FAKE_MODEL.provider,
    model: FAKE_MODEL.id,
    usage: params.usage ?? fakeUsage(1, 1),
    stopReason: params.stopReason ?? "stop",
    errorMessage: params.errorMessage,
    timestamp: 1,
  };
}

/** Events of a plain text answer, streamed as a provider would. */
export function textResponse(text: string): AssistantMessageEvent[] {
  const empty = fakeAssistantMessage({ content: [] });
  const final = fakeAssistantMessage({ content: [{ type: "text", text }] });
  return [
    { type: "start", partial: empty },
    { type: "text_start", contentIndex: 0, partial: empty },
    { type: "text_delta", contentIndex: 0, delta: text, partial: final },
    { type: "text_end", contentIndex: 0, content: text, partial: final },
    { type: "done", reason: "stop", message: final },
  ];
}

/** A stream that finishes at once with a plain text answer. */
export function completedTextStream(text = "ok"): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  for (const event of textResponse(text)) {
    stream.push(event);
  }
  return stream;
}

/** Events of a failed request, as a provider stream reports one. */
export function errorResponse(errorMessage: string): AssistantMessageEvent[] {
  const failure = fakeAssistantMessage({ content: [], stopReason: "error", errorMessage });
  return [{ type: "error", reason: "error", error: failure }];
}

/**
 * Events of an answer the provider cut off at its output limit: what came
 * before the cut, ended with a `length` stop.
 */
export function cutoffResponse(text: string): AssistantMessageEvent[] {
  const final = fakeAssistantMessage({
    content: text ? [{ type: "text", text }] : [],
    stopReason: "length",
  });
  return [
    { type: "start", partial: fakeAssistantMessage({ content: [] }) },
    { type: "done", reason: "length", message: final },
  ];
}

/** Events of an answer that only requests tool calls. */
export function toolCallResponse(toolCalls: ToolCall[]): AssistantMessageEvent[] {
  const final = fakeAssistantMessage({ content: toolCalls, stopReason: "toolUse" });
  const events: AssistantMessageEvent[] = [
    { type: "start", partial: fakeAssistantMessage({ content: [] }) },
  ];
  for (const [index, toolCall] of toolCalls.entries()) {
    events.push(
      { type: "toolcall_start", contentIndex: index, partial: final },
      { type: "toolcall_end", contentIndex: index, toolCall, partial: final },
    );
  }
  events.push({ type: "done", reason: "toolUse", message: final });
  return events;
}

export type FakeStreamCall = {
  model: Model<Api>;
  context: Context;
  options: SimpleStreamOptions | undefined;
};

export type FakeStreamFn = {
  streamFn: StreamFn;
  /** One record per request, in order. */
  calls: FakeStreamCall[];
};

/** What a test tool receives: the call id, its arguments and the run's abort signal. */
export type TestToolExecute = (
  toolCallId: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<AgentToolResult<unknown>>;

/** An agent tool that takes any object as arguments. */
export function createTestTool(
  name: string,
  execute: TestToolExecute,
  extra: Partial<AgentTool> = {},
): AgentTool {
  return {
    name,
    label: name,
    description: `${name} tool`,
    parameters: Type.Object({}),
    execute: async (toolCallId, args, signal) =>
      await execute(toolCallId, args as Record<string, unknown>, signal),
    ...extra,
  };
}

/** A successful text tool result. */
export function textToolResult(text: string): AgentToolResult<unknown> {
  return { content: [{ type: "text", text }], details: {} };
}

/**
 * A stream function that answers each request with the next script. A script
 * without a terminal event is completed with its last partial message.
 */
export function createFakeStreamFn(scripts: AssistantMessageEvent[][]): FakeStreamFn {
  const calls: FakeStreamCall[] = [];
  const streamFn: StreamFn = (model, context, options) => {
    calls.push({ model, context, options });
    const script = scripts[calls.length - 1] ?? [];
    const stream = createAssistantMessageEventStream();
    let lastPartial: AssistantMessage | undefined;
    for (const event of script) {
      stream.push(event);
      if (event.type !== "done" && event.type !== "error") {
        lastPartial = event.partial;
      }
    }
    const last = script.at(-1);
    if (!last || (last.type !== "done" && last.type !== "error")) {
      stream.end(
        lastPartial ??
          fakeAssistantMessage({ content: [], stopReason: "error", errorMessage: "no script" }),
      );
    }
    return stream;
  };
  return { streamFn, calls };
}

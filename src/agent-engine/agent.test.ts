import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/compat";
import type { JsonObject } from "@earendil-works/pi-ai/compat";
import type { ToolCall } from "@earendil-works/pi-ai/compat";
import { describe, expect, it, vi } from "vitest";
import { EngineAgent } from "./agent.js";
import {
  createFakeStreamFn,
  createTestTool,
  errorResponse,
  FAKE_MODEL,
  fakeAssistantMessage,
  textResponse,
  textToolResult,
  toolCallResponse,
} from "./test-helpers/fake-stream.js";
import type { AgentEvent, AgentMessage, AgentTool } from "./types.js";

const userMessage = (text: string): AgentMessage => ({ role: "user", content: text, timestamp: 1 });
const toolCall = (id: string, name: string, args: JsonObject = {}): ToolCall => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});
const roles = (messages: Array<{ role: string }>): string[] =>
  messages.map((message) => message.role);

function createAgent(
  streamFn: ReturnType<typeof createFakeStreamFn>["streamFn"],
  tools: AgentTool[] = [],
) {
  const agent = new EngineAgent({
    initialState: { model: FAKE_MODEL, systemPrompt: "SYSTEM", tools },
    streamFn,
  });
  const events: AgentEvent[] = [];
  agent.subscribe((event) => {
    events.push(event);
  });
  return { agent, events };
}

describe("EngineAgent", () => {
  it("runs a plain turn: lifecycle events in order, the reply kept in state", async () => {
    const fake = createFakeStreamFn([textResponse("Hello")]);
    const { agent, events } = createAgent(fake.streamFn);

    await agent.prompt("hi");

    expect(events.map((event) => event.type)).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_update",
      "message_update",
      "message_update",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
    expect(agent.state.messages).toEqual([
      expect.objectContaining({ role: "user", content: "hi" }),
      fakeAssistantMessage({ content: [{ type: "text", text: "Hello" }] }),
    ]);
    expect(agent.state.isStreaming).toBe(false);
    expect(agent.state.streamingMessage).toBeUndefined();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.context).toEqual({
      systemPrompt: "SYSTEM",
      messages: [expect.objectContaining({ role: "user", content: "hi" })],
      tools: [],
    });
    expect(fake.calls[0]?.model).toBe(FAKE_MODEL);
  });

  it("executes a tool call and feeds the result back before the next request", async () => {
    const executed: Array<[string, Record<string, unknown>]> = [];
    const read = createTestTool("read", async (id, args) => {
      executed.push([id, args]);
      return textToolResult("PARITY-ALPHA");
    });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("call_alpha", "read", { path: "alpha.txt" })]),
      textResponse("done"),
    ]);
    const { agent, events } = createAgent(fake.streamFn, [read]);

    await agent.prompt("read it");

    expect(executed).toEqual([["call_alpha", { path: "alpha.txt" }]]);
    expect(fake.calls).toHaveLength(2);
    expect(roles(fake.calls[1]?.context.messages ?? [])).toEqual([
      "user",
      "assistant",
      "toolResult",
    ]);
    expect(fake.calls[1]?.context.messages?.[2]).toMatchObject({
      role: "toolResult",
      toolCallId: "call_alpha",
      toolName: "read",
      isError: false,
    });
    expect(
      events.filter((event) => event.type.startsWith("tool_execution")).map((event) => event.type),
    ).toEqual(["tool_execution_start", "tool_execution_end"]);
    expect(events.find((event) => event.type === "tool_execution_start")).toMatchObject({
      toolCallId: "call_alpha",
      toolName: "read",
      args: { path: "alpha.txt" },
    });
    // The tool result is also announced as a message, before the next request.
    const types = events.map((event) => event.type);
    const resultStart = types.indexOf("tool_execution_end");
    expect(types.slice(resultStart, resultStart + 3)).toEqual([
      "tool_execution_end",
      "message_start",
      "message_end",
    ]);
    expect(agent.state.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "assistant",
    ]);
    expect(fake.calls[1]?.context.tools).toEqual([read]);
  });

  it("runs independent tool calls concurrently and reports their results in call order", async () => {
    const order: string[] = [];
    const slow = createTestTool("slow", async () => {
      order.push("slow:start");
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push("slow:end");
      return textToolResult("slow");
    });
    const fast = createTestTool("fast", async () => {
      order.push("fast:start");
      order.push("fast:end");
      return textToolResult("fast");
    });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("c1", "slow"), toolCall("c2", "fast")]),
      textResponse("done"),
    ]);
    const { agent, events } = createAgent(fake.streamFn, [slow, fast]);

    await agent.prompt("both");

    expect(order).toEqual(["slow:start", "fast:start", "fast:end", "slow:end"]);
    const toolEvents = events.flatMap((event) =>
      event.type === "tool_execution_start" || event.type === "tool_execution_end"
        ? [[event.type, event.toolCallId]]
        : [],
    );
    expect(toolEvents).toEqual([
      ["tool_execution_start", "c1"],
      ["tool_execution_start", "c2"],
      ["tool_execution_end", "c2"],
      ["tool_execution_end", "c1"],
    ]);
    expect(
      (fake.calls[1]?.context.messages ?? []).map(
        (message) => (message as { toolCallId?: string }).toolCallId,
      ),
    ).toEqual([undefined, undefined, "c1", "c2"]);
  });

  it("runs a tool that asks to run alone one at a time, before or after the others", async () => {
    const order: string[] = [];
    const make = (name: string): AgentTool =>
      createTestTool(name, async () => {
        order.push(`${name}:start`);
        await new Promise((resolve) => setTimeout(resolve, name === "first" ? 20 : 5));
        order.push(`${name}:end`);
        return textToolResult(name);
      });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("c1", "first"), toolCall("c2", "second")]),
      textResponse("done"),
    ]);
    const { agent } = createAgent(fake.streamFn, [
      make("first"),
      { ...make("second"), executionMode: "sequential" },
    ]);

    await agent.prompt("seq");

    expect(order).toEqual(["first:start", "first:end", "second:start", "second:end"]);
    expect(agent.state.messages.filter((message) => message.role === "toolResult")).toHaveLength(2);
  });

  it("answers an unknown tool call with an error result and never executes anything", async () => {
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("call_unknown", "no_such_tool")]),
      textResponse("Recovered"),
    ]);
    const { agent, events } = createAgent(fake.streamFn);

    await agent.prompt("do the thing");

    const end = events.find((event) => event.type === "tool_execution_end");
    expect(end).toMatchObject({
      toolCallId: "call_unknown",
      toolName: "no_such_tool",
      isError: true,
      result: { content: [{ type: "text", text: "Tool no_such_tool not found" }] },
    });
    expect(fake.calls[1]?.context.messages?.[2]).toMatchObject({
      role: "toolResult",
      isError: true,
    });
  });

  it("turns a thrown tool error into an error result and keeps the run going", async () => {
    const failing = createTestTool("fail", async () => {
      throw new Error("boom");
    });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("c1", "fail")]),
      textResponse("recovered"),
    ]);
    const { agent } = createAgent(fake.streamFn, [failing]);

    await agent.prompt("try");

    expect(fake.calls[1]?.context.messages?.[2]).toMatchObject({
      role: "toolResult",
      isError: true,
      content: [{ type: "text", text: "boom" }],
    });
  });

  it("lets beforeToolCall block a call and afterToolCall rewrite a result", async () => {
    let executed = 0;
    const tool = createTestTool("tool", async () => {
      executed += 1;
      return textToolResult("raw");
    });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("c1", "tool"), toolCall("c2", "tool")]),
      textResponse("x"),
    ]);
    const agent = new EngineAgent({
      initialState: { model: FAKE_MODEL, tools: [tool] },
      streamFn: fake.streamFn,
      beforeToolCall: async ({ toolCall: call }) =>
        call.id === "c1" ? { block: true, reason: "not allowed" } : undefined,
      afterToolCall: async () => ({ content: [{ type: "text", text: "rewritten" }] }),
    });
    const events: AgentEvent[] = [];
    agent.subscribe((event) => {
      events.push(event);
    });

    await agent.prompt("go");

    expect(executed).toBe(1);
    const results =
      fake.calls[1]?.context.messages?.filter((message) => message.role === "toolResult") ?? [];
    expect(results.map((message) => message.content)).toEqual([
      [{ type: "text", text: "not allowed" }],
      [{ type: "text", text: "rewritten" }],
    ]);
    expect(events.filter((event) => event.type === "tool_execution_start")).toHaveLength(2);
  });

  it("injects a steering message after the tool results of the running turn", async () => {
    let agentRef: EngineAgent | undefined;
    const tool = createTestTool("tool", async (toolCallId) => {
      // The tool runs in both turns; only the first one queues a steering message.
      if (toolCallId === "c1") {
        agentRef?.steer(userMessage("STEER-NOTE"));
      }
      return textToolResult("ok");
    });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("c1", "tool")]),
      toolCallResponse([toolCall("c2", "tool")]),
      textResponse("Task done"),
    ]);
    const { agent, events } = createAgent(fake.streamFn, [tool]);
    agentRef = agent;

    await agent.prompt("Start the task");

    const second = fake.calls[1]?.context.messages ?? [];
    expect(roles(second)).toEqual(["user", "assistant", "toolResult", "user"]);
    expect(second[3]).toEqual(userMessage("STEER-NOTE"));
    // Tool calls run before turn_end; the steering message opens the next turn.
    expect(events.map((event) => event.type)).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_update",
      "message_update",
      "message_end",
      "tool_execution_start",
      "tool_execution_end",
      "message_start",
      "message_end",
      "turn_end",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_update",
      "message_update",
      "message_end",
      "tool_execution_start",
      "tool_execution_end",
      "message_start",
      "message_end",
      "turn_end",
      "turn_start",
      "message_start",
      "message_update",
      "message_update",
      "message_update",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
  });

  it("runs follow-up messages only after the agent would have stopped", async () => {
    let agentRef: EngineAgent | undefined;
    const tool = createTestTool("tool", async () => {
      agentRef?.followUp(userMessage("and then this"));
      return textToolResult("ok");
    });
    const fake = createFakeStreamFn([
      toolCallResponse([toolCall("c1", "tool")]),
      textResponse("first answer"),
      textResponse("follow-up answer"),
    ]);
    const { agent, events } = createAgent(fake.streamFn, [tool]);
    agentRef = agent;

    await agent.prompt("start");

    expect(fake.calls).toHaveLength(3);
    expect(roles(fake.calls[2]?.context.messages ?? [])).toEqual([
      "user",
      "assistant",
      "toolResult",
      "assistant",
      "user",
    ]);
    expect(events.filter((event) => event.type === "agent_start")).toHaveLength(1);
    expect(events.filter((event) => event.type === "turn_start")).toHaveLength(3);
    expect(agent.hasQueuedMessages()).toBe(false);
  });

  it("ends an aborted run with an aborted assistant message and makes no further request", async () => {
    const partial = fakeAssistantMessage({ content: [{ type: "text", text: "partial text" }] });
    const aborted = fakeAssistantMessage({
      content: [{ type: "text", text: "partial text" }],
      stopReason: "aborted",
    });
    const calls: Array<{ signal?: AbortSignal }> = [];
    const { agent, events } = createAgent((model, context, options) => {
      calls.push({ signal: options?.signal });
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "start", partial });
      options?.signal?.addEventListener("abort", () => {
        stream.push({ type: "error", reason: "aborted", error: aborted });
      });
      return stream;
    });

    const running = agent.prompt("abort me");
    expect(agent.state.isStreaming).toBe(true);
    // A real transport only sees the abort once the request is under way.
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    agent.abort();
    await running;

    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(agent.state.messages).toEqual([
      expect.objectContaining({ role: "user", content: "abort me" }),
      aborted,
    ]);
    expect(events.map((event) => event.type).slice(-3)).toEqual([
      "message_end",
      "turn_end",
      "agent_end",
    ]);
    expect(agent.state.isStreaming).toBe(false);
    await expect(agent.waitForIdle()).resolves.toBeUndefined();
  });

  it("ends a run whose stream throws with an error assistant message", async () => {
    const { agent, events } = createAgent(() => {
      throw new Error("transport exploded");
    });

    await agent.prompt("hi");

    expect(agent.state.messages.at(-1)).toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: "transport exploded",
    });
    expect(events.map((event) => event.type)).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
    expect(agent.state.errorMessage).toBe("transport exploded");
  });

  it("stops after an error reply without retrying on its own", async () => {
    const fake = createFakeStreamFn([errorResponse("500 parity boom")]);
    const { agent, events } = createAgent(fake.streamFn);

    await agent.prompt("hi");

    expect(fake.calls).toHaveLength(1);
    expect(agent.state.messages.at(-1)).toMatchObject({
      stopReason: "error",
      errorMessage: "500 parity boom",
    });
    expect(events.at(-1)).toMatchObject({ type: "agent_end" });
  });

  it("refuses a second prompt while a run is active", async () => {
    let release = (): void => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { agent } = createAgent(() => {
      const stream = createAssistantMessageEventStream();
      void released.then(() => {
        stream.push({
          type: "done",
          reason: "stop",
          message: fakeAssistantMessage({ content: [] }),
        });
      });
      return stream;
    });
    const running = agent.prompt("first");
    await expect(agent.prompt("second")).rejects.toThrow(/already processing a prompt/u);
    release();
    await running;
    expect(agent.state.messages.filter((message) => message.role === "user")).toHaveLength(1);
  });

  it("copies arrays assigned to state and works on a snapshot of the transcript", async () => {
    const fake = createFakeStreamFn([textResponse("ok")]);
    const { agent } = createAgent(fake.streamFn);
    const history = [userMessage("old")];
    agent.state.messages = history;
    history.push(userMessage("sneaked in"));

    expect(agent.state.messages).toEqual([userMessage("old")]);
    await agent.prompt("new");
    expect(
      agent.state.messages.map((message) => (message as { content?: unknown }).content),
    ).toEqual(["old", "new", [{ type: "text", text: "ok" }]]);
  });

  it("lets transformContext and convertToLlm shape what the model sees", async () => {
    const fake = createFakeStreamFn([textResponse("ok")]);
    const agent = new EngineAgent({
      initialState: { model: FAKE_MODEL },
      streamFn: fake.streamFn,
      transformContext: async (messages) =>
        messages.filter((message) => !(message.role === "user" && message.content === "drop me")),
      convertToLlm: (messages) =>
        messages.flatMap((message) =>
          message.role === "custom"
            ? [{ role: "user" as const, content: message.content, timestamp: message.timestamp }]
            : message.role === "user" ||
                message.role === "assistant" ||
                message.role === "toolResult"
              ? [message]
              : [],
        ),
    });

    await agent.prompt([
      userMessage("drop me"),
      { role: "custom", customType: "note", content: "context note", display: false, timestamp: 1 },
    ]);

    expect(fake.calls[0]?.context.messages).toEqual([
      { role: "user", content: "context note", timestamp: 1 },
    ]);
    expect(agent.state.messages).toHaveLength(3);
  });

  it("continue() reruns from the transcript as it stands", async () => {
    const fake = createFakeStreamFn([errorResponse("503 unavailable"), textResponse("back")]);
    const { agent } = createAgent(fake.streamFn);
    await agent.prompt("hi");

    // What the session does before a retry: drop the failed assistant message.
    agent.state.messages = agent.state.messages.slice(0, -1);
    await agent.continue();

    expect(fake.calls).toHaveLength(2);
    expect(roles(fake.calls[1]?.context.messages ?? [])).toEqual(["user"]);
    expect(agent.state.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" });
    await expect(agent.continue()).rejects.toThrow(/Cannot continue from message role: assistant/u);
  });

  it("resolves the API key per request through getApiKey", async () => {
    const fake = createFakeStreamFn([textResponse("ok")]);
    let keys = 0;
    const agent = new EngineAgent({
      initialState: { model: FAKE_MODEL },
      streamFn: fake.streamFn,
      getApiKey: () => {
        keys += 1;
        return `key-${keys}`;
      },
    });

    await agent.prompt("hi");
    await agent.prompt("again");

    expect(fake.calls.map((call) => call.options?.apiKey)).toEqual(["key-1", "key-2"]);
  });
});

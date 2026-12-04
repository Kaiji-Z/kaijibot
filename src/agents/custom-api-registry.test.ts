import {
  complete,
  completeSimple,
  createAssistantMessageEventStream,
  getApiProvider,
  resetApiProviders,
  type Api,
  type Context,
  type Tool,
} from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { completedTextStream, FAKE_MODEL } from "../agent-engine/test-helpers/fake-stream.js";
import type { StreamFn } from "../agent-engine/types.js";
import { ensureCustomApiRegistered } from "./custom-api-registry.js";

const CUSTOM_API = "test-custom-api" as Api;

describe("ensureCustomApiRegistered", () => {
  afterEach(() => {
    resetApiProviders();
  });

  it("registers a custom api provider once", () => {
    const streamFn = vi.fn(() => createAssistantMessageEventStream());

    expect(ensureCustomApiRegistered(CUSTOM_API, streamFn)).toBe(true);
    expect(ensureCustomApiRegistered(CUSTOM_API, streamFn)).toBe(false);

    const provider = getApiProvider(CUSTOM_API);
    expect(provider).toBeDefined();
  });

  it("delegates both stream entrypoints to the provided stream function", () => {
    const stream = createAssistantMessageEventStream();
    const streamFn = vi.fn(() => stream);
    ensureCustomApiRegistered(CUSTOM_API, streamFn);

    const provider = getApiProvider(CUSTOM_API);
    expect(provider).toBeDefined();

    const model = { api: CUSTOM_API, provider: "custom", id: "m" };
    const context = { messages: [] };
    const options = { maxTokens: 32 };

    expect(provider?.stream(model as never, context as never, options as never)).toBe(stream);
    expect(provider?.streamSimple(model as never, context as never, options as never)).toBe(stream);
    expect(streamFn).toHaveBeenCalledTimes(2);
  });

  it("hands the stream function the system prompt and tools when dispatched through pi-ai", async () => {
    const received: Context[] = [];
    const streamFn: StreamFn = (_model, context) => {
      received.push(context);
      return completedTextStream();
    };
    ensureCustomApiRegistered(CUSTOM_API, streamFn);
    const tool: Tool = {
      name: "lookup",
      description: "Look a value up.",
      parameters: Type.Object({ key: Type.String() }),
    };
    const context: Context = {
      systemPrompt: "You are Kaiji.",
      tools: [tool],
      messages: [{ role: "user", content: "What is the capital of France?", timestamp: 5 }],
    };
    const model = { ...FAKE_MODEL, api: CUSTOM_API, provider: "custom" };
    const options = { apiKey: "test-key" };

    // `complete` arrives through `stream`, `completeSimple` through `streamSimple`.
    expect((await complete(model, context, options)).stopReason).toBe("stop");
    expect((await completeSimple(model, context, options)).stopReason).toBe("stop");

    expect(received).toEqual([context, context]);
  });
});

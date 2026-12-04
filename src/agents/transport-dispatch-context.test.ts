/**
 * A transport registered with pi-ai must get the system prompt and the tools.
 *
 * pi-ai 1.7 folds both into a leading system message before it dispatches, and
 * a transport reading `context.systemPrompt` / `context.tools` finds nothing:
 * `Context` declares both optional, so this compiles and the request goes out
 * without them. These tests go through pi-ai's dispatch (`completeSimple`) — the
 * only way an alias api or a provider plugin is reached — and look at the
 * request the transport built.
 */
import {
  completeSimple,
  resetApiProviders,
  type Api,
  type Context,
} from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_MODEL } from "../agent-engine/test-helpers/fake-stream.js";
import { createAnthropicMessagesTransportStreamFn } from "./anthropic-transport-stream.js";
import { ensureCustomApiRegistered } from "./custom-api-registry.js";
import { createOpenAICompletionsTransportStreamFn } from "./openai-transport-stream.js";
import { resolveTransportAwareSimpleApi } from "./provider-transport-stream.js";

const PROMPT = "You are Kaiji. Keep SECRET-MARKER-5c1 out of every reply.";
const tool = {
  name: "lookup",
  description: "Look a value up.",
  parameters: Type.Object({ key: Type.String() }),
};
const QUESTION = "What is the capital of France?";

function contextWith(params: { systemPrompt?: string; tools?: boolean } = {}): Context {
  return {
    ...(params.systemPrompt === undefined ? {} : { systemPrompt: params.systemPrompt }),
    ...(params.tools ? { tools: [tool] } : {}),
    messages: [{ role: "user", content: QUESTION, timestamp: 5 }],
  };
}

/**
 * The request a registered transport builds for a context sent through pi-ai's
 * dispatch. The transport shows the request (`onPayload`) and then stops: an
 * aborted signal ends the send at once, so nothing leaves the process.
 */
async function requestBuiltThroughDispatch(params: {
  api: Api;
  register: () => void;
  context: Context;
}): Promise<Record<string, unknown>> {
  let built: Record<string, unknown> | undefined;
  params.register();
  await completeSimple(
    // A loopback address the request guard refuses without a name lookup.
    { ...FAKE_MODEL, api: params.api, baseUrl: "http://127.0.0.1:9/v1" },
    params.context,
    {
      apiKey: "test-key",
      signal: AbortSignal.abort(),
      onPayload: (payload) => {
        built = payload as Record<string, unknown>;
        return payload;
      },
    },
  );
  if (!built) {
    throw new Error("the transport built no request");
  }
  return built;
}

/** The alias api a model gets when transport overrides are attached. */
function aliasFor(api: Api): Api {
  const alias = resolveTransportAwareSimpleApi(api);
  if (!alias) {
    throw new Error(`${api} has no transport alias`);
  }
  return alias;
}

/** Anthropic wraps user text in content blocks with cache markers; the text is what matters. */
function expectOnlyTheQuestion(payload: Record<string, unknown>): void {
  expect(payload.messages).toEqual([expect.objectContaining({ role: "user" })]);
  expect(JSON.stringify(payload.messages)).toContain(QUESTION);
}

describe("transport dispatch context", () => {
  afterEach(() => {
    resetApiProviders();
  });

  it("carries the system prompt and the tools into an OpenAI completions request", async () => {
    const api = aliasFor("openai-completions");

    const payload = await requestBuiltThroughDispatch({
      api,
      register: () => ensureCustomApiRegistered(api, createOpenAICompletionsTransportStreamFn()),
      context: contextWith({ systemPrompt: PROMPT, tools: true }),
    });

    expect(payload.messages).toEqual([
      { role: "system", content: PROMPT },
      expect.objectContaining({ role: "user", content: QUESTION }),
    ]);
    expect(payload.tools).toEqual([
      expect.objectContaining({
        type: "function",
        function: expect.objectContaining({ name: "lookup" }),
      }),
    ]);
  });

  it("sends no system message and no tools when the context has neither (OpenAI)", async () => {
    const api = aliasFor("openai-completions");

    const payload = await requestBuiltThroughDispatch({
      api,
      register: () => ensureCustomApiRegistered(api, createOpenAICompletionsTransportStreamFn()),
      context: contextWith(),
    });

    expect(payload.messages).toEqual([
      expect.objectContaining({ role: "user", content: QUESTION }),
    ]);
    expect("tools" in payload).toBe(false);
  });

  it("carries the system prompt and the tools into an Anthropic messages request", async () => {
    const api = aliasFor("anthropic-messages");

    const payload = await requestBuiltThroughDispatch({
      api,
      register: () => ensureCustomApiRegistered(api, createAnthropicMessagesTransportStreamFn()),
      context: contextWith({ systemPrompt: PROMPT, tools: true }),
    });

    // The transport may add a cache marker to the block; the prompt text is what matters.
    expect(payload.system).toEqual([expect.objectContaining({ type: "text", text: PROMPT })]);
    expect(payload.tools).toEqual([expect.objectContaining({ name: "lookup" })]);
    expectOnlyTheQuestion(payload);
  });

  it("sends no system message and no tools when the context has neither (Anthropic)", async () => {
    const api = aliasFor("anthropic-messages");

    const payload = await requestBuiltThroughDispatch({
      api,
      register: () => ensureCustomApiRegistered(api, createAnthropicMessagesTransportStreamFn()),
      context: contextWith(),
    });

    expectOnlyTheQuestion(payload);
    expect("system" in payload).toBe(false);
    expect("tools" in payload).toBe(false);
  });
});

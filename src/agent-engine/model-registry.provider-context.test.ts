/**
 * What a provider plugin receives. `ProviderConfigInput.streamSimple` is typed
 * with pi-ai's `Context`, and pi-ai 1.7 dispatches a transcript instead: the
 * system prompt and the tools folded into a leading system message. This pins
 * the hand-off at the registry, where plugins register.
 */
import {
  complete,
  completeSimple,
  resetApiProviders,
  type Api,
  type Context,
  type Tool,
} from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { AuthStorage } from "./auth-storage.js";
import { ModelRegistry } from "./model-registry.js";
import { completedTextStream, FAKE_MODEL } from "./test-helpers/fake-stream.js";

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

describe("ModelRegistry.registerProvider dispatch", () => {
  afterEach(() => {
    resetApiProviders();
  });

  it("hands the provider's stream function the Context its type promises", async () => {
    const received: Context[] = [];
    const registry = ModelRegistry.inMemory(AuthStorage.inMemory({}));
    registry.registerProvider("plugin-provider", {
      api: "plugin-context-api" as Api,
      apiKey: "test-key",
      streamSimple: (_model, dispatched) => {
        received.push(dispatched);
        return completedTextStream();
      },
    });
    const model = { ...FAKE_MODEL, api: "plugin-context-api" as Api, provider: "plugin-provider" };
    const options = { apiKey: "test-key" };

    // `complete` arrives through `stream`, `completeSimple` through `streamSimple`.
    expect((await complete(model, context, options)).stopReason).toBe("stop");
    expect((await completeSimple(model, context, options)).stopReason).toBe("stop");

    expect(received).toEqual([context, context]);
  });
});

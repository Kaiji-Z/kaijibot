import type { Api, Model, ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionContext, ExtensionFactory } from "../../../agent-engine/extensions.js";
import { SessionManager } from "../../../agent-engine/session-store.js";
import { createEngineSession } from "../../../agent-engine/session.js";
import {
  createFakeStreamFn,
  FAKE_MODEL,
  fakeAssistantMessage,
  textResponse,
} from "../../../agent-engine/test-helpers/fake-stream.js";
import type { AgentMessage } from "../../../agent-engine/types.js";
import type { KaijiBotConfig } from "../../../config/config.js";
import type { AgentContextPruningConfig } from "../../../config/types.agent-defaults.js";
import { getContextPruningRuntime } from "../../pi-hooks/context-pruning/runtime.js";
import { log } from "../logger.js";
import { createNativeContextPruning, runContextHandlers } from "./native-context-pruning.js";
import type { NativeSessionRegistry } from "./native-session.js";

const MODEL_ID = "claude-sonnet-4-20250514";

/** An Anthropic model: the family cache-TTL pruning is made for. */
const ANTHROPIC_MODEL: Model<Api> = {
  ...FAKE_MODEL,
  id: MODEL_ID,
  name: "Claude Sonnet 4",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "http://anthropic.invalid",
};

/** A config that sets only `agents.defaults.contextPruning`. */
function configWith(contextPruning: Partial<AgentContextPruningConfig>): KaijiBotConfig {
  return {
    agents: { defaults: { contextPruning: contextPruning as AgentContextPruningConfig } },
  } as KaijiBotConfig;
}

function createRegistry(): NativeSessionRegistry {
  return { getApiKeyAndHeaders: vi.fn(async () => ({ ok: false, error: "no key" })) };
}

function createPruning(
  cfg: KaijiBotConfig | undefined,
  sessionManager: SessionManager,
  model: Model<Api> = ANTHROPIC_MODEL,
) {
  return createNativeContextPruning({
    cfg,
    sessionManager,
    provider: model.provider,
    modelId: model.id,
    model,
    modelRegistry: createRegistry(),
  });
}

/** The last assistant message is protected; this leaves the tool result before it exposed. */
const EXPOSING_CONFIG = configWith({ mode: "cache-ttl", ttl: "1h", keepLastAssistants: 1 });

describe("createNativeContextPruning", () => {
  const sessionManager = SessionManager.inMemory();

  it("is absent without the setting, with the setting off, and for a model without a prompt cache", () => {
    expect(createPruning(undefined, sessionManager)).toBeUndefined();
    expect(createPruning(configWith({ mode: "off" }), sessionManager)).toBeUndefined();
    expect(createPruning(EXPOSING_CONFIG, sessionManager, FAKE_MODEL)).toBeUndefined();
  });

  it("is present in cache-ttl mode and keys the pruner's runtime by the store it was built with", () => {
    expect(createPruning(EXPOSING_CONFIG, sessionManager)).toBeTypeOf("function");
    expect(getContextPruningRuntime(sessionManager)).toMatchObject({
      settings: { mode: "cache-ttl", ttlMs: 60 * 60 * 1000, keepLastAssistants: 1 },
      contextWindowTokens: ANTHROPIC_MODEL.contextWindow,
      lastCacheTouchAt: null,
    });
  });
});

describe("runContextHandlers", () => {
  const context = {
    sessionManager: SessionManager.inMemory(),
    modelRegistry: createRegistry(),
    model: ANTHROPIC_MODEL,
  };
  const userMessage = (text: string): AgentMessage => ({
    role: "user",
    content: text,
    timestamp: 1,
  });
  const input = [userMessage("first"), userMessage("second")];
  const replaced = [userMessage("replaced")];

  it("hands the handlers a copy of the messages, and returns it when nothing is replaced", async () => {
    const seen: AgentMessage[][] = [];
    const factory: ExtensionFactory = (api) => {
      api.on("context", (event) => {
        seen.push(event.messages);
      });
    };

    const output = await runContextHandlers(factory, context)(input);

    expect(output).toEqual(input);
    expect(output).not.toBe(input);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(input);
    expect(seen[0]).not.toBe(input);
  });

  it("runs the handlers in order, each on what the one before returned", async () => {
    const order: string[] = [];
    const described = (messages: AgentMessage[]): string =>
      messages
        .map((message) => (message.role === "user" ? message.content : message.role))
        .join(",");
    const second = [userMessage("second replacement")];
    const factory: ExtensionFactory = (api) => {
      api.on("context", async (event) => {
        order.push(`first sees ${described(event.messages)}`);
        return { messages: replaced };
      });
      api.on("context", async (event) => {
        order.push(`second sees ${described(event.messages)}`);
        return { messages: second };
      });
    };

    await expect(runContextHandlers(factory, context)(input)).resolves.toEqual(second);
    expect(order).toEqual(["first sees first,second", "second sees replaced"]);
  });

  it("keeps the current messages when a handler returns nothing", async () => {
    const factory: ExtensionFactory = (api) => {
      api.on("context", async () => ({ messages: replaced }));
      api.on("context", async () => undefined);
      api.on("context", () => ({}));
    };

    await expect(runContextHandlers(factory, context)(input)).resolves.toEqual(replaced);
  });

  it("logs a handler that throws and goes on with the next one", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const factory: ExtensionFactory = (api) => {
      api.on("context", async () => {
        throw new Error("boom");
      });
      api.on("context", async () => ({ messages: replaced }));
    };

    await expect(runContextHandlers(factory, context)(input)).resolves.toEqual(replaced);
    expect(warn).toHaveBeenCalledWith("Error in context handler: boom");
  });

  it("ignores handlers of other events and passes the context as it is", async () => {
    const seen: ExtensionContext[] = [];
    const factory: ExtensionFactory = (api) => {
      api.on("session_before_compact", () => {});
      api.on("context", (_event, ctx) => {
        seen.push(ctx);
      });
    };

    await runContextHandlers(factory, context)(input);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.sessionManager).toBe(context.sessionManager);
    expect(seen[0]?.modelRegistry).toBe(context.modelRegistry);
    expect(seen[0]?.model).toBe(ANTHROPIC_MODEL);
  });

  it("still copies the messages when the extension has no context handler", async () => {
    const factory: ExtensionFactory = (api) => {
      api.on("session_before_compact", () => {});
    };

    const output = await runContextHandlers(factory, context)(input);

    expect(output).toEqual(input);
    expect(output).not.toBe(input);
  });
});

describe("cache-TTL pruning inside an engine session", () => {
  const BIG_RESULT_CHARS = 300_000;
  const bigResultText = `${"head ".repeat(200)}${"x".repeat(BIG_RESULT_CHARS)}`.slice(
    0,
    BIG_RESULT_CHARS,
  );
  const trimmedResultText = `${bigResultText.slice(0, 1500)}
...
${bigResultText.slice(-1500)}

[Tool result trimmed: kept first 1500 chars and last 1500 chars of ${BIG_RESULT_CHARS} chars.]`;

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A transcript whose tool result lies before the protected tail: user, call, result, answer. */
  function createStore(): SessionManager {
    const store = SessionManager.inMemory();
    store.appendMessage({ role: "user", content: "read the file", timestamp: 1 });
    store.appendMessage(
      fakeAssistantMessage({
        content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "a.txt" } }],
        stopReason: "toolUse",
      }),
    );
    const result: ToolResultMessage = {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      content: [{ type: "text", text: bigResultText }],
      isError: false,
      timestamp: 2,
    };
    store.appendMessage(result);
    store.appendMessage(fakeAssistantMessage({ content: [{ type: "text", text: "Here it is." }] }));
    return store;
  }

  /**
   * The entry an attempt writes when it ends on a cache-TTL model
   * (`appendAttemptCacheTtlIfNeeded`): when the prompt cache was last touched.
   */
  function recordTouch(store: SessionManager, timestamp: number): void {
    store.appendCustomEntry("kaijibot.cache-ttl", {
      timestamp,
      provider: ANTHROPIC_MODEL.provider,
      modelId: ANTHROPIC_MODEL.id,
    });
  }

  function createSession(cfg: KaijiBotConfig | undefined, store: SessionManager) {
    const fake = createFakeStreamFn([
      textResponse("first answer"),
      textResponse("second answer"),
      textResponse("third answer"),
    ]);
    const session = createEngineSession({
      model: ANTHROPIC_MODEL,
      thinkingLevel: "off",
      tools: [],
      sessionManager: store,
      streamFn: fake.streamFn,
      compactionSettings: () => ({
        enabled: false,
        reserveTokens: 16_384,
        keepRecentTokens: 20_000,
      }),
      transformContext: createPruning(cfg, store),
    });
    /** The text of the tool result in the request of a model call. */
    const toolResultTextOf = (call: number): string | undefined => {
      const message = fake.calls[call]?.context.messages.find(
        (candidate) => candidate.role === "toolResult",
      );
      if (message?.role !== "toolResult" || message.content[0]?.type !== "text") {
        return undefined;
      }
      return message.content[0].text;
    };
    const storedToolResultTexts = (): string[] =>
      store
        .getEntries()
        .flatMap((entry) => (entry.type === "message" ? [entry.message] : []))
        .filter((message) => message.role === "toolResult")
        .map((message) => (message as ToolResultMessage).content[0])
        .map((block) => (block.type === "text" ? block.text : ""));
    return { session, store, toolResultTextOf, storedToolResultTexts };
  }

  const NOW = new Date("2026-12-01T00:00:00Z");
  const HOUR_MS = 60 * 60 * 1000;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  it("leaves a first run alone: with no recorded touch there is no cold cache to prune for", async () => {
    const { session, toolResultTextOf } = createSession(EXPOSING_CONFIG, createStore());

    await session.prompt("summarize it");

    expect(toolResultTextOf(0)).toBe(bigResultText);
  });

  it("sends the pruned tool result once the recorded touch is older than the TTL, and leaves the stored transcript as it was", async () => {
    const store = createStore();
    // The previous run of this session ended two hours ago: the cache is cold.
    recordTouch(store, NOW.getTime() - 2 * HOUR_MS);
    const { session, toolResultTextOf, storedToolResultTexts } = createSession(
      EXPOSING_CONFIG,
      store,
    );

    await session.prompt("summarize it");

    expect(toolResultTextOf(0)).toBe(trimmedResultText);
    expect(storedToolResultTexts()).toEqual([bigResultText]);
  });

  it("leaves the context alone while the setting is off", async () => {
    const store = createStore();
    recordTouch(store, NOW.getTime() - 2 * HOUR_MS);
    const { session, toolResultTextOf } = createSession(configWith({ mode: "off" }), store);

    await session.prompt("summarize it");

    expect(toolResultTextOf(0)).toBe(bigResultText);
  });

  it("leaves the context alone while the recorded touch is inside the TTL", async () => {
    const store = createStore();
    recordTouch(store, NOW.getTime() - 60_000);
    const { session, toolResultTextOf } = createSession(EXPOSING_CONFIG, store);
    expect(getContextPruningRuntime(store)).toMatchObject({
      lastCacheTouchAt: NOW.getTime() - 60_000,
    });

    await session.prompt("summarize it");

    expect(toolResultTextOf(0)).toBe(bigResultText);
  });

  it("prunes again only after the TTL has passed since the last prune", async () => {
    const store = createStore();
    recordTouch(store, NOW.getTime() - 2 * HOUR_MS);
    const { session, toolResultTextOf } = createSession(EXPOSING_CONFIG, store);

    await session.prompt("first");
    expect(toolResultTextOf(0)).toBe(trimmedResultText);

    // Inside the hour after a prune the prompt cache may still be warm: the
    // model gets the context unchanged rather than a second different prefix.
    await session.prompt("second");
    expect(toolResultTextOf(1)).toBe(bigResultText);

    vi.setSystemTime(NOW.getTime() + HOUR_MS + 1);
    await session.prompt("third");
    expect(toolResultTextOf(2)).toBe(trimmedResultText);
  });
});

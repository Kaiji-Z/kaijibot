import type { Api, Model } from "@earendil-works/pi-ai";
import type {
  ExtensionContext,
  ExtensionFactory,
  SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import type { CompactionPreparation } from "../../../agent-engine/compaction.js";
import type {
  BeforeCompactEvent,
  BeforeCompactHook,
} from "../../../agent-engine/session-compaction.js";
import { SessionManager } from "../../../agent-engine/session-store.js";
import type { KaijiBotConfig } from "../../../config/config.js";
import type { AgentCompactionConfig } from "../../../config/types.agent-defaults.js";
import { consumeCompactionSafeguardCancelReason } from "../../pi-hooks/compaction-safeguard-runtime.js";
import { createNativeCompactionHook, runBeforeCompactHandlers } from "./native-compaction-hook.js";
import type { NativeSessionRegistry } from "./native-session.js";

const MODEL: Model<Api> = {
  id: "parity-model",
  name: "Parity model",
  api: "openai-completions",
  provider: "parity",
  baseUrl: "http://parity.invalid/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4096,
};

/** A config that sets only `agents.defaults.compaction`. */
function configWith(compaction: Partial<AgentCompactionConfig>): KaijiBotConfig {
  return {
    agents: { defaults: { compaction: compaction as AgentCompactionConfig } },
  } as KaijiBotConfig;
}

function createRegistry(result: Awaited<ReturnType<NativeSessionRegistry["getApiKeyAndHeaders"]>>) {
  return { getApiKeyAndHeaders: vi.fn(async () => result) };
}

function event(overrides: Partial<CompactionPreparation> = {}): BeforeCompactEvent {
  return {
    type: "session_before_compact",
    preparation: {
      firstKeptEntryId: "kept-1",
      messagesToSummarize: [],
      turnPrefixMessages: [],
      isSplitTurn: false,
      tokensBefore: 20_100,
      previousSummary: undefined,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
      ...overrides,
    },
    branchEntries: [],
    customInstructions: undefined,
    signal: new AbortController().signal,
  };
}

const compaction = (summary: string) => ({
  compaction: {
    summary,
    firstKeptEntryId: "kept-1",
    tokensBefore: 20_100,
  },
});

describe("createNativeCompactionHook", () => {
  const sessionManager = SessionManager.inMemory();

  function hookFor(
    cfg: KaijiBotConfig | undefined,
    registry = createRegistry({ ok: false, error: "no key" }),
  ) {
    return createNativeCompactionHook({
      cfg,
      sessionManager,
      provider: "parity",
      modelId: MODEL.id,
      model: MODEL,
      modelRegistry: registry,
    });
  }

  it("is absent while the compaction mode is default and no provider is configured", () => {
    expect(hookFor(undefined)).toBeUndefined();
    expect(hookFor(configWith({}))).toBeUndefined();
    expect(hookFor(configWith({ mode: "default" }))).toBeUndefined();
  });

  it("is present in safeguard mode and with a compaction provider", () => {
    expect(hookFor(configWith({ mode: "safeguard" }))).toBeTypeOf("function");
    expect(hookFor(configWith({ provider: "some-provider" }))).toBeTypeOf("function");
  });

  it("runs the safeguard: with nothing real to summarize it writes a boundary and makes no model call", async () => {
    const registry = createRegistry({ ok: true, apiKey: "test" });
    const hook = hookFor(configWith({ mode: "safeguard" }), registry);

    await expect(hook?.(event())).resolves.toEqual({
      compaction: {
        summary: expect.stringContaining("No prior history."),
        firstKeptEntryId: "kept-1",
        tokensBefore: 20_100,
      },
    });
    expect(registry.getApiKeyAndHeaders).not.toHaveBeenCalled();
  });

  it("hands the safeguard the store, the registry and the model it was built with", async () => {
    const registry = createRegistry({ ok: false, error: "no key" });
    const hook = hookFor(configWith({ mode: "safeguard" }), registry);
    expect(hook).toBeDefined();
    // A real message sends the safeguard down its model path, which starts by
    // resolving credentials through the registry.
    const messagesToSummarize: CompactionPreparation["messagesToSummarize"] = [
      { role: "user", content: "please summarize the plan", timestamp: 1 },
    ];

    await expect(hook?.(event({ messagesToSummarize }))).resolves.toEqual({ cancel: true });

    expect(registry.getApiKeyAndHeaders).toHaveBeenCalledWith(MODEL);
    expect(consumeCompactionSafeguardCancelReason(sessionManager)).toBe(
      "Compaction safeguard could not resolve request credentials for parity/parity-model: no key",
    );
  });
});

describe("runBeforeCompactHandlers", () => {
  const context = {
    sessionManager: SessionManager.inMemory(),
    modelRegistry: createRegistry({ ok: false, error: "no key" }),
    model: MODEL,
  };

  it("runs the handlers in order, skips one that throws and keeps the last compaction", async () => {
    const order: string[] = [];
    const factory: ExtensionFactory = (api) => {
      api.on("session_before_compact", async () => {
        order.push("first");
        throw new Error("boom");
      });
      api.on("session_before_compact", async () => {
        order.push("second");
        return compaction("A");
      });
      api.on("session_before_compact", async () => {
        order.push("third");
        return compaction("B");
      });
    };

    const result = await runBeforeCompactHandlers(factory, context)(event());

    expect(order).toEqual(["first", "second", "third"]);
    expect(result).toEqual(compaction("B"));
  });

  it("returns a cancel at once, without running the handlers after it", async () => {
    const later = vi.fn();
    const factory: ExtensionFactory = (api) => {
      api.on("session_before_compact", async () => ({ cancel: true }));
      api.on("session_before_compact", later);
    };

    await expect(runBeforeCompactHandlers(factory, context)(event())).resolves.toEqual({
      cancel: true,
    });
    expect(later).not.toHaveBeenCalled();
  });

  it("lets a later result replace an earlier one, as pi does, but not an empty return", async () => {
    const factory: ExtensionFactory = (api) => {
      api.on("session_before_compact", async () => compaction("A"));
      api.on("session_before_compact", async () => undefined);
      api.on("session_before_compact", async () => ({}));
    };

    // An empty object is a result without a compaction: the engine summarizes itself.
    await expect(runBeforeCompactHandlers(factory, context)(event())).resolves.toEqual({});
  });

  it("keeps an earlier compaction when later handlers return nothing", async () => {
    const factory: ExtensionFactory = (api) => {
      api.on("session_before_compact", async () => compaction("A"));
      api.on("session_before_compact", async () => undefined);
    };

    await expect(runBeforeCompactHandlers(factory, context)(event())).resolves.toEqual(
      compaction("A"),
    );
  });

  it("ignores handlers of other events and passes the event and the context as they are", async () => {
    const seen: Array<{ event: SessionBeforeCompactEvent; ctx: ExtensionContext }> = [];
    const factory: ExtensionFactory = (api) => {
      api.on("session_start", () => {});
      api.on("session_before_compact", async (received, ctx) => {
        seen.push({ event: received, ctx });
        return compaction("A");
      });
    };
    const sent = event();

    await runBeforeCompactHandlers(factory, context)(sent);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.event).toBe(sent);
    expect(seen[0]?.ctx.sessionManager).toBe(context.sessionManager);
    expect(seen[0]?.ctx.modelRegistry).toBe(context.modelRegistry);
    expect(seen[0]?.ctx.model).toBe(MODEL);
  });

  it("runs nothing when the extension has no compaction handler", async () => {
    const factory: ExtensionFactory = (api) => {
      api.on("session_start", () => {});
    };
    const hook: BeforeCompactHook = runBeforeCompactHandlers(factory, context);

    await expect(hook(event())).resolves.toBeUndefined();
  });
});

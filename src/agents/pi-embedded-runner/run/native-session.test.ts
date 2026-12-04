import {
  createAssistantMessageEventStream,
  streamSimple as piStreamSimple,
  type Api,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolDefinition } from "../../../agent-engine/extensions.js";
import type { AgentMessage } from "../../../agent-engine/types.js";
import {
  createDefaultNativeSessionDeps,
  createNativeCompactionAuth,
  createNativeConvertToLlm,
  createNativeSessionStreamFn,
  resolveNativeSessionTools,
  type NativeSessionDeps,
  type NativeSessionSettings,
} from "./native-session.js";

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

const MISSING_KEY = 'No API key found for provider "parity". Auth store: /tmp/auth-profiles.json';
const PLACEHOLDER = "Image reading is disabled.";

function createSettings(overrides: Partial<NativeSessionSettings> = {}): NativeSessionSettings {
  return {
    getBlockImages: () => false,
    getCompactionSettings: () => ({
      enabled: true,
      reserveTokens: 16_384,
      keepRecentTokens: 20_000,
    }),
    getEnableInstallTelemetry: () => false,
    getFollowUpMode: () => "one-at-a-time",
    getHttpIdleTimeoutMs: () => 120_000,
    getProviderRetrySettings: () => ({
      timeoutMs: undefined,
      maxRetries: undefined,
      maxRetryDelayMs: 60_000,
    }),
    getRetrySettings: () => ({ enabled: true, maxRetries: 3, baseDelayMs: 2000 }),
    getSteeringMode: () => "one-at-a-time",
    getThinkingBudgets: () => undefined,
    getTransport: () => "auto",
    getWebSocketConnectTimeoutMs: () => undefined,
    ...overrides,
  };
}

function definition(name: string, execute?: ToolDefinition["execute"]): ToolDefinition {
  return {
    name,
    label: name,
    description: `${name} tool`,
    parameters: Type.Object({}),
    execute:
      execute ??
      (async () => ({
        content: [{ type: "text" as const, text: name }],
        details: {},
      })),
  };
}

type StreamFnParams = Parameters<typeof createNativeSessionStreamFn>[0];

// The pi-ai call is injected rather than mocked: in a non-isolated lane another
// test file may have loaded `native-session.ts` with the real binding already.
const streamSimple = vi.fn<NativeSessionDeps["streamSimple"]>();

function createStreamFn(params: StreamFnParams) {
  return createNativeSessionStreamFn(params, { streamSimple });
}

beforeEach(() => {
  streamSimple.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveNativeSessionTools", () => {
  it("lists pi's default built-in names first, then the rest in the order given", () => {
    const tools = resolveNativeSessionTools([
      definition("exec"),
      definition("write"),
      definition("read"),
      definition("edit"),
    ]);

    expect(tools.map((tool) => tool.name)).toEqual(["read", "edit", "write", "exec"]);
  });

  it("offers exactly what the runner passes and never adds a tool of its own", () => {
    expect(resolveNativeSessionTools([])).toEqual([]);
    expect(resolveNativeSessionTools([definition("bash")]).map((tool) => tool.name)).toEqual([
      "bash",
    ]);
  });

  it("lets a later definition of the same name replace the earlier one and keep its position", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const tools = resolveNativeSessionTools([
      definition("read", first),
      definition("exec"),
      definition("read", second),
    ]);

    expect(tools.map((tool) => tool.name)).toEqual(["read", "exec"]);
    const onUpdate = vi.fn();
    const signal = new AbortController().signal;
    await tools[0]?.execute("call_1", { path: "a.txt" }, signal, onUpdate);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith("call_1", { path: "a.txt" }, signal, onUpdate, undefined);
  });
});

describe("createNativeSessionStreamFn", () => {
  const context = {
    systemPrompt: "SYSTEM",
    messages: [{ role: "user" as const, content: "hi", timestamp: 1 }],
    tools: [],
  };

  it("ends in pi-ai's streamSimple when the caller injects nothing", () => {
    expect(createDefaultNativeSessionDeps().streamSimple).toBe(piStreamSimple);
  });

  it("throws the registry's error when the model has no credentials, before any request", async () => {
    const streamFn = createStreamFn({
      modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: false, error: MISSING_KEY }) },
      settingsManager: createSettings(),
    });

    await expect(streamFn(MODEL, context)).rejects.toThrow(MISSING_KEY);
    expect(streamSimple).not.toHaveBeenCalled();
  });

  it("streams through pi-ai with the registry key and the settings' limits", async () => {
    const stream = createAssistantMessageEventStream();
    streamSimple.mockReturnValue(stream);
    const streamFn = createStreamFn({
      modelRegistry: {
        getApiKeyAndHeaders: async () => ({
          ok: true,
          apiKey: "key-1",
          headers: { "x-auth": "a" },
        }),
      },
      // An idle timeout of 0 means "no timeout", which SDKs need as a large value.
      settingsManager: createSettings({ getHttpIdleTimeoutMs: () => 0 }),
    });

    await expect(streamFn(MODEL, context, { sessionId: "session-1" })).resolves.toBe(stream);

    expect(streamSimple).toHaveBeenCalledTimes(1);
    expect(streamSimple).toHaveBeenCalledWith(MODEL, context, {
      apiKey: "key-1",
      timeoutMs: 2_147_483_647,
      websocketConnectTimeoutMs: undefined,
      maxRetries: undefined,
      maxRetryDelayMs: 60_000,
      headers: { "x-auth": "a" },
      sessionId: "session-1",
    });
  });

  it("keeps the timeouts and retries the caller asks for", async () => {
    streamSimple.mockReturnValue(createAssistantMessageEventStream());
    const streamFn = createStreamFn({
      modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "key-1" }) },
      settingsManager: createSettings({
        getHttpIdleTimeoutMs: () => 30_000,
        getProviderRetrySettings: () => ({
          timeoutMs: 9_000,
          maxRetries: 4,
          maxRetryDelayMs: 5_000,
        }),
      }),
    });

    await streamFn(MODEL, context, { timeoutMs: 1_000, maxRetries: 1 });

    expect(streamSimple).toHaveBeenCalledWith(
      MODEL,
      context,
      expect.objectContaining({ timeoutMs: 1_000, maxRetries: 1, maxRetryDelayMs: 5_000 }),
    );
  });

  it("falls back to the provider retry timeout when the caller sets none", async () => {
    streamSimple.mockReturnValue(createAssistantMessageEventStream());
    const streamFn = createStreamFn({
      modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "key-1" }) },
      settingsManager: createSettings({
        getProviderRetrySettings: () => ({
          timeoutMs: 9_000,
          maxRetries: 4,
          maxRetryDelayMs: 5_000,
        }),
      }),
    });

    await streamFn(MODEL, context);

    expect(streamSimple).toHaveBeenCalledWith(
      MODEL,
      context,
      expect.objectContaining({ timeoutMs: 9_000, maxRetries: 4 }),
    );
  });

  it("adds pi's attribution headers only where pi adds them and only with telemetry on", async () => {
    streamSimple.mockReturnValue(createAssistantMessageEventStream());
    const openrouterModel: Model<Api> = {
      ...MODEL,
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
    };
    const modelRegistry = {
      getApiKeyAndHeaders: async () => ({
        ok: true as const,
        apiKey: "key-1",
        headers: { "x-auth": "a" },
      }),
    };

    const withTelemetry = createStreamFn({
      modelRegistry,
      settingsManager: createSettings({ getEnableInstallTelemetry: () => true }),
    });
    await withTelemetry(openrouterModel, context);
    expect(streamSimple).toHaveBeenLastCalledWith(
      openrouterModel,
      context,
      expect.objectContaining({
        headers: {
          "HTTP-Referer": "https://pi.dev",
          "X-OpenRouter-Title": "pi",
          "X-OpenRouter-Categories": "cli-agent",
          "x-auth": "a",
        },
      }),
    );

    // An unattributed host gets the registry headers only.
    await withTelemetry(MODEL, context);
    expect(streamSimple).toHaveBeenLastCalledWith(
      MODEL,
      context,
      expect.objectContaining({ headers: { "x-auth": "a" } }),
    );

    // PI_TELEMETRY=0 turns the attribution off, as in pi.
    vi.stubEnv("PI_TELEMETRY", "0");
    await withTelemetry(openrouterModel, context);
    expect(streamSimple).toHaveBeenLastCalledWith(
      openrouterModel,
      context,
      expect.objectContaining({ headers: { "x-auth": "a" } }),
    );
  });
});

describe("createNativeConvertToLlm", () => {
  const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
  const text = (value: string) => ({ type: "text" as const, text: value });

  it("passes images through unless blockImages is set, and still converts custom messages", () => {
    const convert = createNativeConvertToLlm({ getBlockImages: () => false });
    const messages: AgentMessage[] = [
      { role: "user", content: [text("look"), image], timestamp: 1 },
      { role: "custom", customType: "note", content: "META", display: false, timestamp: 2 },
    ];

    expect(convert(messages)).toEqual([
      { role: "user", content: [text("look"), image], timestamp: 1 },
      { role: "user", content: [text("META")], timestamp: 2 },
    ]);
  });

  it("replaces images with one placeholder in a row when blockImages is set", () => {
    let blocked = true;
    const convert = createNativeConvertToLlm({ getBlockImages: () => blocked });
    const messages: AgentMessage[] = [
      {
        role: "user",
        content: [image, image, text("gap"), image],
        timestamp: 1,
      },
      {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read",
        content: [image],
        isError: false,
        timestamp: 2,
      },
    ];

    expect(convert(messages)).toEqual([
      {
        role: "user",
        content: [text(PLACEHOLDER), text("gap"), text(PLACEHOLDER)],
        timestamp: 1,
      },
      {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read",
        content: [text(PLACEHOLDER)],
        isError: false,
        timestamp: 2,
      },
    ]);

    // The setting is read per call, so a change takes effect mid-session.
    blocked = false;
    expect(convert(messages)).toEqual(messages);
  });
});

describe("createNativeCompactionAuth", () => {
  type Registry = Parameters<typeof createNativeCompactionAuth>[0];

  it("hands the summary request the registry's key and headers", async () => {
    const getApiKeyAndHeaders = vi.fn<Registry["getApiKeyAndHeaders"]>().mockResolvedValue({
      ok: true,
      apiKey: "key-1",
      headers: { "x-project": "9" },
    });

    await expect(createNativeCompactionAuth({ getApiKeyAndHeaders })(MODEL)).resolves.toEqual({
      apiKey: "key-1",
      headers: { "x-project": "9" },
    });
    expect(getApiKeyAndHeaders).toHaveBeenCalledWith(MODEL);
  });

  it("resolves nothing when the registry has no key", async () => {
    const getApiKeyAndHeaders = vi.fn<Registry["getApiKeyAndHeaders"]>().mockResolvedValue({
      ok: false,
      error: 'No API key found for provider "parity".',
    });

    await expect(createNativeCompactionAuth({ getApiKeyAndHeaders })(MODEL)).resolves.toEqual({});
  });
});

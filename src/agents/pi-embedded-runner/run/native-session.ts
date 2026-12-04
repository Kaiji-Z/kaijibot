/**
 * Bridges the runner to KaijiBot's own agent loop (`src/agent-engine/`).
 *
 * The loop, the session store, the settings manager and the model registry
 * (API keys, request headers) are the engine's, and so is the type of the tool
 * definitions; the runner builds those definitions and hands them in. The
 * helpers below reproduce what pi's
 * `createAgentSession` and `AgentSession` did with those inputs, ported from
 * pi-coding-agent 0.79.4 (`dist/core/sdk.js`, `dist/core/agent-session.js`,
 * `dist/core/extensions/wrapper.js`, `dist/core/provider-attribution.js`,
 * `dist/core/telemetry.js`; MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi) so that a run sends the same requests
 * pi's loop sent.
 */

import { streamSimple } from "@earendil-works/pi-ai/compat";
import type { Api, ImageContent, Message, Model, TextContent } from "@earendil-works/pi-ai/compat";
import type { ToolDefinition } from "../../../agent-engine/extensions.js";
import type { ModelRegistryLike } from "../../../agent-engine/model-registry.js";
import type { CompactionAuth } from "../../../agent-engine/session-compaction.js";
import { convertToLlm as convertSessionMessagesToLlm } from "../../../agent-engine/session-messages.js";
import type { SettingsManager } from "../../../agent-engine/settings.js";
import type {
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  StreamFn,
} from "../../../agent-engine/types.js";

/** The settings the engine session reads: the part of the engine's `SettingsManager` a session consumes. */
export type NativeSessionSettings = Pick<
  SettingsManager,
  | "getBlockImages"
  | "getCompactionSettings"
  | "getEnableInstallTelemetry"
  | "getFollowUpMode"
  | "getHttpIdleTimeoutMs"
  | "getProviderRetrySettings"
  | "getRetrySettings"
  | "getSteeringMode"
  | "getThinkingBudgets"
  | "getTransport"
  | "getWebSocketConnectTimeoutMs"
>;

/** Where requests get their credentials and headers: the engine's model registry. */
export type NativeSessionRegistry = Pick<ModelRegistryLike, "getApiKeyAndHeaders">;

/** pi's session activates these built-in tools first, in this order. */
const PI_DEFAULT_ACTIVE_TOOL_NAMES = ["read", "bash", "edit", "write"];

const BLOCKED_IMAGE_PLACEHOLDER = "Image reading is disabled.";

const OPENROUTER_HOST = "openrouter.ai";
const NVIDIA_NIM_HOST = "integrate.api.nvidia.com";
const CLOUDFLARE_API_HOST = "api.cloudflare.com";
const CLOUDFLARE_AI_GATEWAY_HOST = "gateway.ai.cloudflare.com";
const OPENCODE_HOST = "opencode.ai";

function matchesHost(baseUrl: string, expectedHost: string): boolean {
  try {
    return new URL(baseUrl).hostname === expectedHost;
  } catch {
    return false;
  }
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const normalized = value.toLowerCase();
  return value === "1" || normalized === "true" || normalized === "yes";
}

function isInstallTelemetryEnabled(
  settingsManager: Pick<SettingsManager, "getEnableInstallTelemetry">,
  telemetryEnv: string | undefined = process.env.PI_TELEMETRY,
): boolean {
  return telemetryEnv !== undefined
    ? isTruthyEnvFlag(telemetryEnv)
    : settingsManager.getEnableInstallTelemetry();
}

function getDefaultAttributionHeaders(
  model: Model<Api>,
  settingsManager: Pick<SettingsManager, "getEnableInstallTelemetry">,
): Record<string, string> | undefined {
  if (!isInstallTelemetryEnabled(settingsManager)) {
    return undefined;
  }
  if (model.provider === "openrouter" || model.baseUrl.includes(OPENROUTER_HOST)) {
    return {
      "HTTP-Referer": "https://pi.dev",
      "X-OpenRouter-Title": "pi",
      "X-OpenRouter-Categories": "cli-agent",
    };
  }
  if (model.provider === "nvidia" || matchesHost(model.baseUrl, NVIDIA_NIM_HOST)) {
    return {
      "X-BILLING-INVOKE-ORIGIN": "Pi",
    };
  }
  if (
    model.provider === "cloudflare-workers-ai" ||
    model.provider === "cloudflare-ai-gateway" ||
    matchesHost(model.baseUrl, CLOUDFLARE_API_HOST) ||
    matchesHost(model.baseUrl, CLOUDFLARE_AI_GATEWAY_HOST)
  ) {
    return {
      "User-Agent": "pi-coding-agent",
    };
  }
  return undefined;
}

function getSessionHeaders(
  model: Model<Api>,
  sessionId: string | undefined,
): Record<string, string> | undefined {
  if (!sessionId) {
    return undefined;
  }
  if (
    model.provider !== "opencode" &&
    model.provider !== "opencode-go" &&
    !matchesHost(model.baseUrl, OPENCODE_HOST)
  ) {
    return undefined;
  }
  return { "x-opencode-session": sessionId, "x-opencode-client": "pi" };
}

function mergeProviderAttributionHeaders(
  model: Model<Api>,
  settingsManager: Pick<SettingsManager, "getEnableInstallTelemetry">,
  sessionId: string | undefined,
  ...headerSources: Array<Record<string, string | null> | undefined>
): Record<string, string> | undefined {
  const merged: Record<string, string> = {
    ...getSessionHeaders(model, sessionId),
    ...getDefaultAttributionHeaders(model, settingsManager),
  };
  for (const headers of headerSources) {
    if (headers) {
      // pi-ai request headers may hold `null`, which drops the header
      for (const [key, value] of Object.entries(headers)) {
        if (typeof value === "string") {
          merged[key] = value;
        }
      }
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * What the stream function takes from outside itself. Tests substitute the
 * pi-ai call; the runner passes nothing and gets `createDefaultNativeSessionDeps`.
 */
export type NativeSessionDeps = {
  streamSimple: typeof streamSimple;
};

export function createDefaultNativeSessionDeps(): NativeSessionDeps {
  return { streamSimple };
}

/**
 * The stream function pi's `createAgentSession` gave its agent: registry auth,
 * then pi-ai's `streamSimple` with the settings' timeouts, retry limits and
 * attribution headers. A missing key throws here, as the first turn's error.
 */
export function createNativeSessionStreamFn(
  params: {
    modelRegistry: NativeSessionRegistry;
    settingsManager: NativeSessionSettings;
  },
  deps: NativeSessionDeps = createDefaultNativeSessionDeps(),
): StreamFn {
  const { modelRegistry, settingsManager } = params;
  const { streamSimple: stream } = deps;
  return async (model, context, options) => {
    const auth = await modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok) {
      throw new Error(auth.error);
    }
    const providerRetrySettings = settingsManager.getProviderRetrySettings();
    const httpIdleTimeoutMs = settingsManager.getHttpIdleTimeoutMs();
    // SDKs treat timeout=0 as 0ms (immediate timeout), not "no timeout".
    const effectiveTimeoutMs = httpIdleTimeoutMs === 0 ? 2_147_483_647 : httpIdleTimeoutMs;
    const timeoutMs = options?.timeoutMs ?? providerRetrySettings.timeoutMs ?? effectiveTimeoutMs;
    const websocketConnectTimeoutMs =
      options?.websocketConnectTimeoutMs ?? settingsManager.getWebSocketConnectTimeoutMs();
    return stream(model, context, {
      ...options,
      apiKey: auth.apiKey,
      timeoutMs,
      websocketConnectTimeoutMs,
      maxRetries: options?.maxRetries ?? providerRetrySettings.maxRetries,
      maxRetryDelayMs: options?.maxRetryDelayMs ?? providerRetrySettings.maxRetryDelayMs,
      headers: mergeProviderAttributionHeaders(
        model,
        settingsManager,
        options?.sessionId,
        auth.headers,
        options?.headers,
      ),
    });
  };
}

/**
 * Credentials for a compaction's summary request, resolved the way pi's
 * session resolves them for a stream function of its own: best effort from the
 * registry. The stream function resolves them again.
 */
export function createNativeCompactionAuth(
  modelRegistry: NativeSessionRegistry,
): (model: Model<Api>) => Promise<CompactionAuth> {
  return async (model) => {
    const auth = await modelRegistry.getApiKeyAndHeaders(model);
    return auth.ok ? { apiKey: auth.apiKey, headers: auth.headers } : {};
  };
}

/**
 * The tools the engine session offers, in the order pi's session activated
 * them: its default built-in names first, then every other definition in the
 * order given. A later definition of the same name replaces the earlier one
 * and keeps its position, like pi's tool registry. Tools pi supplied itself
 * (its `bash`) are absent: the engine offers exactly what the runner passes.
 */
export function resolveNativeSessionTools(definitions: ToolDefinition[]): AgentTool[] {
  const registry = new Map<string, AgentTool>();
  for (const definition of definitions) {
    registry.set(definition.name, {
      name: definition.name,
      label: definition.label,
      description: definition.description,
      parameters: definition.parameters,
      prepareArguments: definition.prepareArguments,
      executionMode: definition.executionMode,
      // pi hands its extension context as the last argument; the runner runs no extensions here.
      execute: (toolCallId, params, signal, onUpdate) =>
        definition.execute(toolCallId, params, signal, onUpdate, undefined as never),
    });
  }
  const activeNames = [
    ...PI_DEFAULT_ACTIVE_TOOL_NAMES.filter((name) => registry.has(name)),
    ...[...registry.keys()].filter((name) => !PI_DEFAULT_ACTIVE_TOOL_NAMES.includes(name)),
  ];
  const tools: AgentTool[] = [];
  for (const name of activeNames) {
    const tool = registry.get(name);
    if (tool) {
      tools.push(tool);
    }
  }
  return tools;
}

/**
 * pi's `convertToLlm` with the `blockImages` setting applied: when images are
 * blocked, every image in a user or tool-result message becomes a text
 * placeholder.
 */
export function createNativeConvertToLlm(
  settingsManager: Pick<SettingsManager, "getBlockImages">,
): AgentLoopConfig["convertToLlm"] {
  const isPlaceholder = (block: TextContent | ImageContent | undefined): boolean =>
    block?.type === "text" && block.text === BLOCKED_IMAGE_PLACEHOLDER;
  return (messages: AgentMessage[]): Message[] => {
    const converted = convertSessionMessagesToLlm(messages);
    // Read the setting per call so mid-session changes take effect.
    if (!settingsManager.getBlockImages()) {
      return converted;
    }
    return converted.map((message) => {
      if (message.role !== "user" && message.role !== "toolResult") {
        return message;
      }
      const content = message.content;
      if (!Array.isArray(content) || !content.some((block) => block.type === "image")) {
        return message;
      }
      const replaced = content.map((block) =>
        block.type === "image" ? { type: "text" as const, text: BLOCKED_IMAGE_PLACEHOLDER } : block,
      );
      // One placeholder in a row is enough.
      const filteredContent = replaced.filter(
        (block, index) =>
          !isPlaceholder(block) || index === 0 || !isPlaceholder(replaced[index - 1]),
      );
      return { ...message, content: filteredContent };
    });
  };
}

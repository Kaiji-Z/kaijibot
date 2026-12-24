import type { StreamFn } from "kaijibot/plugin-sdk/agent-harness-runtime";
import type { ProviderWrapStreamFnContext } from "kaijibot/plugin-sdk/plugin-entry";
import { createSubsystemLogger } from "kaijibot/plugin-sdk/runtime-env";
import { isOpenRouterDeepSeekV4ModelId } from "./models.js";
import { normalizeOpenRouterBaseUrl, OPENROUTER_BASE_URL } from "./provider-catalog.js";

type DeepSeekV4ThinkingLevel = ProviderWrapStreamFnContext["thinkingLevel"];
type DeepSeekV4ReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh";

const log = createSubsystemLogger("openrouter-stream");

function createOpenRouterPayloadPatchStreamWrapper(
  baseStreamFn: StreamFn | undefined,
  patchFn: (params: { payload: Record<string, unknown>; model: Parameters<StreamFn>[0] }) => void,
  opts?: {
    shouldPatch?: (params: {
      model: Parameters<StreamFn>[0];
      context: Parameters<StreamFn>[1];
      options: Parameters<StreamFn>[2];
    }) => boolean;
  },
): StreamFn {
  if (!baseStreamFn) {
    throw new Error("openrouter stream: base stream fn not provided");
  }
  const wrapper: StreamFn = (model, context, options) => {
    const shouldPatch = opts?.shouldPatch?.({ model, context, options }) ?? true;
    if (!shouldPatch) {
      return baseStreamFn(model, context, options);
    }
    const originalOnPayload = options?.onPayload;
    return baseStreamFn(model, context, {
      ...options,
      onPayload: (payload) => {
        if (payload && typeof payload === "object") {
          patchFn({ payload: payload as Record<string, unknown>, model });
        }
        return originalOnPayload?.(payload, model);
      },
    });
  };
  return wrapper;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

function isOpenRouterAnthropicModelId(modelId: unknown): boolean {
  const normalized = readString(modelId)?.toLowerCase();
  return (
    normalized?.startsWith("anthropic/") === true ||
    normalized?.startsWith("openrouter/anthropic/") === true
  );
}

function isVerifiedOpenRouterRoute(model: Parameters<StreamFn>[0]): boolean {
  const provider = readString(model.provider)?.toLowerCase();
  const baseUrl = readString(model.baseUrl);
  if (baseUrl) {
    return normalizeOpenRouterBaseUrl(baseUrl) === OPENROUTER_BASE_URL;
  }
  return provider === "openrouter";
}

function shouldPatchAnthropicOpenRouterModel(model: Parameters<StreamFn>[0]): boolean {
  const api = readString(model.api);
  return (
    (api === undefined || api === "openai-completions") && isOpenRouterAnthropicModelId(model.id)
  );
}

function shouldPatchDeepSeekV4OpenRouterPayload(model: Parameters<StreamFn>[0]): boolean {
  const api = readString(model.api);
  return (
    (api === undefined || api === "openai-completions") &&
    isOpenRouterDeepSeekV4ModelId(model.id) &&
    isVerifiedOpenRouterRoute(model)
  );
}

function shouldPatchOpenRouterRoutingPayload(model: Parameters<StreamFn>[0]): boolean {
  const api = readString(model.api);
  return (api === undefined || api === "openai-completions") && isVerifiedOpenRouterRoute(model);
}

function assistantMessageHasOpenAIToolCalls(message: Record<string, unknown>): boolean {
  return Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
}

function isAnthropicToolCallContentBlock(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    ((value as { type?: unknown }).type === "tool_use" ||
      (value as { type?: unknown }).type === "toolCall")
  );
}

function assistantMessageHasAnthropicToolUse(message: Record<string, unknown>): boolean {
  const content = message.content;
  return Array.isArray(content) && content.some(isAnthropicToolCallContentBlock);
}

function shouldStripOpenRouterTrailingMessage(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }
  const message = value as Record<string, unknown>;
  return (
    message.role === "assistant" &&
    !assistantMessageHasOpenAIToolCalls(message) &&
    !assistantMessageHasAnthropicToolUse(message)
  );
}

function stripTrailingOpenRouterAssistantPrefillMessages(payload: Record<string, unknown>): number {
  const messages = payload.messages;
  if (!Array.isArray(messages)) {
    return 0;
  }

  let keep = messages.length;
  while (keep > 0 && shouldStripOpenRouterTrailingMessage(messages[keep - 1])) {
    keep -= 1;
  }
  if (keep === messages.length) {
    return 0;
  }
  const stripped = messages.length - keep;
  messages.splice(keep);
  return stripped;
}

function resolveOpenRouterDeepSeekV4ReasoningEffort(
  thinkingLevel: DeepSeekV4ThinkingLevel | "max",
): DeepSeekV4ReasoningEffort {
  switch (thinkingLevel) {
    case "minimal":
    case "low":
    case "medium":
    case "high":
    case "xhigh":
      return thinkingLevel;
    case "max":
      // OpenRouter routes DeepSeek V4 through its unified reasoning ladder,
      // which tops out at "xhigh".
      return "xhigh";
    case "adaptive":
      return "medium";
    case "off":
    case undefined:
      return "high";
  }
  return "high";
}

type OpenRouterAnthropicReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh";

function resolveOpenRouterAnthropicReasoningEffort(
  thinkingLevel: DeepSeekV4ThinkingLevel,
): OpenRouterAnthropicReasoningEffort | undefined {
  // Decide on the raw string: the core ladder has no "max", but a caller may
  // still pass it, and it collapses onto the ladder's top.
  const raw: string | undefined = thinkingLevel;
  if (raw === undefined || raw === "off" || raw === "auto") {
    return undefined;
  }
  if (raw === "adaptive") {
    return "high";
  }
  const effort = raw as OpenRouterAnthropicReasoningEffort;
  return effort === "minimal" ||
    effort === "low" ||
    effort === "medium" ||
    effort === "high" ||
    effort === "xhigh"
    ? effort
    : "xhigh";
}

// DeepSeek V4 rejects replayed assistant turns that carry no reasoning field
// while thinking is enabled. Backfill only trailing plain assistant messages:
// tool-call turns (OpenAI or Anthropic shape) must stay untouched.
function backfillTrailingAssistantReasoningContent(payload: Record<string, unknown>): void {
  const messages = payload.messages;
  if (!Array.isArray(messages)) {
    return;
  }
  let index = messages.length;
  while (index > 0 && shouldStripOpenRouterTrailingMessage(messages[index - 1])) {
    const message = messages[index - 1] as Record<string, unknown>;
    if (message.reasoning_content === undefined) {
      message.reasoning_content = "";
    }
    index -= 1;
  }
}

/**
 * The level this call asks for: the loop can escalate a later step in-run, so
 * the call's own reasoning wins over the run's starting level. pi's level
 * vocabulary is wider than the core ThinkLevel ("max" exists), so the result
 * carries it and the effort resolver's fallback keeps unknown names on the
 * provider default.
 */
function resolveDeepSeekV4CallThinkingLevel(
  runLevel: DeepSeekV4ThinkingLevel,
  callReasoning: NonNullable<Parameters<StreamFn>[2]>["reasoning"],
): DeepSeekV4ThinkingLevel | "max" {
  return callReasoning !== undefined && callReasoning !== runLevel ? callReasoning : runLevel;
}

function isEnabledReasoningValue(value: unknown): boolean {
  if (value === undefined || value === null || value === false) {
    return false;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized !== "" && normalized !== "off" && normalized !== "none";
  }
  return true;
}

function isOpenRouterReasoningPayloadEnabled(payload: Record<string, unknown>): boolean {
  return (
    isEnabledReasoningValue(payload.reasoning) || isEnabledReasoningValue(payload.reasoning_effort)
  );
}

function injectOpenRouterRouting(
  baseStreamFn: StreamFn | undefined,
  providerRouting?: Record<string, unknown>,
): StreamFn | undefined {
  if (!providerRouting) {
    return baseStreamFn;
  }
  const routedStreamFn: StreamFn = (model, context, options) =>
    (
      baseStreamFn ??
      ((nextModel) => {
        throw new Error(
          `OpenRouter routing wrapper requires an underlying streamFn for ${nextModel.id}.`,
        );
      })
    )(
      {
        ...model,
        compat: { ...model.compat, openRouterRouting: providerRouting },
      } as typeof model,
      context,
      options,
    );
  return createOpenRouterPayloadPatchStreamWrapper(
    routedStreamFn,
    ({ payload }) => {
      if (payload.provider === undefined) {
        payload.provider = providerRouting;
      }
    },
    {
      shouldPatch: ({ model }) => shouldPatchOpenRouterRoutingPayload(model),
    },
  );
}

function createOpenRouterAnthropicPrefillWrapper(
  baseStreamFn: StreamFn | undefined,
  thinkingLevel: ProviderWrapStreamFnContext["thinkingLevel"],
): StreamFn {
  const effort = resolveOpenRouterAnthropicReasoningEffort(thinkingLevel);
  return createOpenRouterPayloadPatchStreamWrapper(
    baseStreamFn,
    ({ payload, model }) => {
      if (effort !== undefined) {
        payload.reasoning = { effort };
      }
      if (effort === undefined || !isVerifiedOpenRouterRoute(model)) {
        return;
      }
      const stripped = stripTrailingOpenRouterAssistantPrefillMessages(payload);
      if (stripped > 0) {
        log.warn(
          `removed ${stripped} trailing assistant prefill message${stripped === 1 ? "" : "s"} because OpenRouter-routed Anthropic reasoning requires conversations to end with a user turn`,
        );
      }
    },
    {
      shouldPatch: ({ model }) => shouldPatchAnthropicOpenRouterModel(model),
    },
  );
}

export function createOpenRouterDeepSeekV4ThinkingWrapper(
  baseStreamFn: StreamFn | undefined,
  thinkingLevel: ProviderWrapStreamFnContext["thinkingLevel"],
): StreamFn | undefined {
  if (!baseStreamFn) {
    return undefined;
  }
  const wrapper: StreamFn = (model, context, options) => {
    if (!shouldPatchDeepSeekV4OpenRouterPayload(model)) {
      return baseStreamFn(model, context, options);
    }
    const originalOnPayload = options?.onPayload;
    return baseStreamFn(model, context, {
      ...options,
      onPayload: (payload) => {
        if (payload && typeof payload === "object") {
          const p = payload as Record<string, unknown>;
          p.reasoning_effort = resolveOpenRouterDeepSeekV4ReasoningEffort(
            resolveDeepSeekV4CallThinkingLevel(thinkingLevel, options?.reasoning),
          );
          if (!isOpenRouterReasoningPayloadEnabled(p)) {
            p.reasoning = { enabled: true, exclude: false };
          }
          if (Array.isArray(p.messages)) {
            p.thinking = { type: "enabled" };
            backfillTrailingAssistantReasoningContent(p);
          }
        }
        return originalOnPayload?.(payload, model);
      },
    });
  };
  return wrapper;
}

export function wrapOpenRouterProviderStream(
  ctx: ProviderWrapStreamFnContext,
): StreamFn | null | undefined {
  const providerRouting =
    ctx.extraParams?.provider != null && typeof ctx.extraParams.provider === "object"
      ? (ctx.extraParams.provider as Record<string, unknown>)
      : undefined;
  const routedStreamFn = providerRouting
    ? injectOpenRouterRouting(ctx.streamFn, providerRouting)
    : ctx.streamFn;
  return createOpenRouterAnthropicPrefillWrapper(
    createOpenRouterDeepSeekV4ThinkingWrapper(routedStreamFn, ctx.thinkingLevel),
    ctx.thinkingLevel,
  );
}

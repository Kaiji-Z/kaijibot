import type { StreamFn } from "kaijibot/plugin-sdk/agent-harness-runtime";
import type { ProviderWrapStreamFnContext } from "kaijibot/plugin-sdk/plugin-entry";
import { normalizeProviderId } from "kaijibot/plugin-sdk/provider-model-shared";

type QwenThinkingLevel = ProviderWrapStreamFnContext["thinkingLevel"];
type QwenThinkingFormat = string | undefined;
type QwenCallReasoning = NonNullable<Parameters<StreamFn>[2]>["reasoning"];
type QwenCallThinkingLevel = QwenThinkingLevel | QwenCallReasoning;

function isQwenProviderId(providerId: string): boolean {
  const normalized = normalizeProviderId(providerId);
  return (
    normalized === "qwen" ||
    normalized === "modelstudio" ||
    normalized === "qwencloud" ||
    normalized === "dashscope"
  );
}

function setQwenChatTemplateThinking(payload: Record<string, unknown>, enabled: boolean): void {
  const existing = payload.chat_template_kwargs;
  if (existing && typeof existing === "object" && !Array.isArray(existing)) {
    const next: Record<string, unknown> = {
      ...(existing as Record<string, unknown>),
      enable_thinking: enabled,
    };
    if (!Object.hasOwn(next, "preserve_thinking")) {
      next.preserve_thinking = true;
    }
    payload.chat_template_kwargs = next;
    return;
  }
  payload.chat_template_kwargs = {
    enable_thinking: enabled,
    preserve_thinking: true,
  };
}

function readQwenThinkingFormatFromModel(model: Parameters<StreamFn>[0]): QwenThinkingFormat {
  if (model.api !== "openai-completions") {
    return undefined;
  }
  const compat =
    model.compat && typeof model.compat === "object"
      ? (model.compat as { thinkingFormat?: unknown })
      : undefined;
  return typeof compat?.thinkingFormat === "string" ? compat.thinkingFormat : undefined;
}

/**
 * The level this call asks for: the loop can move a later step to another
 * level in-run, so the call's own reasoning wins over the run's level.
 */
function resolveQwenCallThinkingLevel(
  runLevel: QwenThinkingLevel,
  callReasoning: QwenCallReasoning,
): QwenCallThinkingLevel {
  return callReasoning !== undefined && callReasoning !== runLevel ? callReasoning : runLevel;
}

function isQwenThinkingDisabled(callLevel: QwenCallThinkingLevel): boolean {
  if (callLevel === undefined || callLevel === "off") {
    return true;
  }
  // "none" is Qwen's wire value for disabling thinking on models that support
  // reasoning_effort; pi's level vocabulary has no such name, so compare the
  // raw value.
  return (callLevel as string) === "none";
}

type QwenLevelMapModel = { thinkingLevelMap?: unknown };

/**
 * The reasoning effort to send for this call: the value the model's
 * thinkingLevelMap declares for the level, when the model declares one.
 * Qwen's DashScope endpoint takes `reasoning_effort` alongside
 * `enable_thinking`, but rejects a request that carries both
 * `reasoning_effort` and `thinking_budget` (Model Studio docs, 2026-12).
 * Models without a declared map keep the old behaviour of sending only the
 * on/off switch, so an unmapped model never receives a raw level name it may
 * reject.
 */
function resolveQwenDeclaredEffort(
  model: QwenLevelMapModel,
  callLevel: QwenCallThinkingLevel,
): string | undefined {
  if (callLevel === undefined || isQwenThinkingDisabled(callLevel)) {
    return undefined;
  }
  const levelMap = model.thinkingLevelMap;
  if (!levelMap || typeof levelMap !== "object" || Array.isArray(levelMap)) {
    return undefined;
  }
  const mapped = (levelMap as Record<string, unknown>)[callLevel];
  return typeof mapped === "string" && mapped.length > 0 ? mapped : undefined;
}

function createQwenPayloadPatchStreamWrapper(
  baseStreamFn: StreamFn | undefined,
  patchFn: (params: {
    payload: Record<string, unknown>;
    model: Parameters<StreamFn>[0];
    options: Parameters<StreamFn>[2];
  }) => void,
  opts: {
    shouldPatch?: (params: {
      model: Parameters<StreamFn>[0];
      context: Parameters<StreamFn>[1];
      options: Parameters<StreamFn>[2];
    }) => boolean;
  },
): StreamFn {
  const wrapper: StreamFn = (model, context, options) => {
    if (!baseStreamFn) {
      throw new Error("qwen stream: base stream fn not provided");
    }
    const shouldPatch = opts.shouldPatch?.({ model, context, options }) ?? true;
    if (!shouldPatch) {
      return baseStreamFn(model, context, options);
    }
    const originalOnPayload = options?.onPayload;
    return baseStreamFn(model, context, {
      ...options,
      onPayload: (payload) => {
        if (payload && typeof payload === "object") {
          patchFn({
            payload: payload as Record<string, unknown>,
            model,
            options,
          });
        }
        return originalOnPayload?.(payload, model);
      },
    });
  };
  return wrapper;
}

export function createQwenThinkingWrapper(
  baseStreamFn: StreamFn | undefined,
  thinkingLevel: QwenThinkingLevel,
  thinkingFormat?: QwenThinkingFormat,
): StreamFn {
  return createQwenPayloadPatchStreamWrapper(
    baseStreamFn,
    ({ payload: payloadObj, model, options }) => {
      const callLevel = resolveQwenCallThinkingLevel(thinkingLevel, options?.reasoning);
      const enableThinking = !isQwenThinkingDisabled(callLevel);
      const effectiveThinkingFormat = thinkingFormat ?? readQwenThinkingFormatFromModel(model);
      if (effectiveThinkingFormat === "qwen-chat-template") {
        setQwenChatTemplateThinking(payloadObj, enableThinking);
        delete payloadObj.enable_thinking;
        delete payloadObj.reasoning_effort;
      } else {
        payloadObj.enable_thinking = enableThinking;
        const declaredEffort = resolveQwenDeclaredEffort(model, callLevel);
        if (declaredEffort !== undefined) {
          // The endpoint rejects a request carrying effort and budget together.
          delete payloadObj.thinking_budget;
          payloadObj.reasoning_effort = declaredEffort;
        } else {
          delete payloadObj.reasoning_effort;
        }
      }
      delete payloadObj.reasoningEffort;
      delete payloadObj.reasoning;
    },
    {
      shouldPatch: ({ model }) => model.api === "openai-completions" && model.reasoning,
    },
  );
}

export function wrapQwenProviderStream(ctx: ProviderWrapStreamFnContext): StreamFn | undefined {
  if (!isQwenProviderId(ctx.provider) || (ctx.model && ctx.model.api !== "openai-completions")) {
    return undefined;
  }
  return createQwenThinkingWrapper(
    ctx.streamFn,
    ctx.thinkingLevel,
    ctx.model ? readQwenThinkingFormatFromModel(ctx.model) : undefined,
  );
}

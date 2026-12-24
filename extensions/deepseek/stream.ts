import type { StreamFn } from "kaijibot/plugin-sdk/agent-harness-runtime";
import type { ProviderWrapStreamFnContext } from "kaijibot/plugin-sdk/plugin-entry";
import { isDeepSeekV4ModelRef } from "./models.js";

type DeepSeekThinkingLevel = ProviderWrapStreamFnContext["thinkingLevel"];

// DeepSeek V4 exposes a single `reasoning_effort` control whose supported
// values are a subset of KaijiBot thinking levels: the two strongest levels
// collapse onto "max", the two weakest onto "low".
const DEEPSEEK_V4_EFFORT_BY_LEVEL: Readonly<Record<string, string>> = {
  minimal: "low",
  low: "low",
  medium: "high",
  high: "high",
  xhigh: "max",
  max: "max",
};

function isThinkingDisabled(level: DeepSeekThinkingLevel): boolean {
  // The context only delivers ThinkLevel values, but the wrapper is also driven
  // directly (tests, future callers) and "none" is treated like "off".
  const raw: string | undefined = level;
  return raw === undefined || raw === "off" || raw === "none";
}

function resolveDeepSeekEffort(level: DeepSeekThinkingLevel): string | undefined {
  if (typeof level !== "string") {
    return undefined;
  }
  return DEEPSEEK_V4_EFFORT_BY_LEVEL[level];
}

// DeepSeek V4 rejects replayed assistant turns that carry no reasoning field
// while thinking is enabled (e.g. turns originally produced by another
// provider), and rejects stale reasoning fields once thinking is disabled.
function normalizeReplayedAssistantReasoning(
  payload: Record<string, unknown>,
  enabled: boolean,
): void {
  const messages = payload.messages;
  if (!Array.isArray(messages)) {
    return;
  }
  for (const message of messages) {
    if (!message || typeof message !== "object") {
      continue;
    }
    const wire = message as Record<string, unknown>;
    if (wire.role !== "assistant") {
      continue;
    }
    if (enabled) {
      if (wire.reasoning_content === undefined) {
        wire.reasoning_content = "";
      }
      continue;
    }
    delete wire.reasoning_content;
    delete wire.reasoningContent;
  }
}

export function createDeepSeekV4ThinkingWrapper(
  baseStreamFn: ProviderWrapStreamFnContext["streamFn"],
  thinkingLevel: DeepSeekThinkingLevel,
): ProviderWrapStreamFnContext["streamFn"] | undefined {
  if (!baseStreamFn) {
    return undefined;
  }
  const enabled = !isThinkingDisabled(thinkingLevel);
  const effort = enabled ? resolveDeepSeekEffort(thinkingLevel) : undefined;
  const wrapper: StreamFn = (model, context, options) => {
    const originalOnPayload = options?.onPayload;
    return baseStreamFn(model, context, {
      ...options,
      onPayload: (payload) => {
        if (payload && typeof payload === "object" && isDeepSeekV4ModelRef(model)) {
          const p = payload as Record<string, unknown>;
          if (enabled) {
            p.thinking = { type: "enabled" };
            if (effort !== undefined) {
              p.reasoning_effort = effort;
            }
          } else {
            p.thinking = { type: "disabled" };
            delete p.reasoning_effort;
            delete p.reasoningEffort;
          }
          normalizeReplayedAssistantReasoning(p, enabled);
        }
        return originalOnPayload?.(payload, model);
      },
    });
  };
  return wrapper;
}

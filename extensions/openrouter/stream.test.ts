import type { Context, Model } from "@earendil-works/pi-ai/compat";
import type { StreamFn } from "kaijibot/plugin-sdk/agent-harness-runtime";
import { describe, expect, it } from "vitest";
import { createOpenRouterDeepSeekV4ThinkingWrapper } from "./stream.js";

type OpenRouterStreamModel = Model<"openai-completions">;

function captureEffort(params: {
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "adaptive";
  reasoning?: string;
  modelId?: string;
  initialPayload?: Record<string, unknown>;
}): Record<string, unknown> {
  let captured: Record<string, unknown> = {};
  const payload = { ...params.initialPayload };
  const baseStreamFn: StreamFn = (model, _context, options) => {
    options?.onPayload?.(payload, model);
    captured = payload;
    return {} as ReturnType<StreamFn>;
  };

  const wrapped = createOpenRouterDeepSeekV4ThinkingWrapper(
    baseStreamFn,
    params.thinkingLevel ?? "low",
  );
  void wrapped?.(
    {
      api: "openai-completions",
      provider: "openrouter",
      id: params.modelId ?? "deepseek/deepseek-v4-pro",
    } as OpenRouterStreamModel,
    { messages: [] } as Context,
    params.reasoning === undefined ? {} : ({ reasoning: params.reasoning } as never),
  );

  return captured;
}

describe("openrouter deepseek v4 thinking wrapper", () => {
  it("sends the run-level effort when the call asks for none", () => {
    expect(captureEffort({ thinkingLevel: "low" })).toEqual({ reasoning_effort: "low" });
  });

  it("lets an in-run escalated call reasoning win over the run level", () => {
    const payload = captureEffort({ thinkingLevel: "low", reasoning: "xhigh" });
    expect(payload.reasoning_effort).toBe("xhigh");
  });

  it("keeps the run-level effort when the call reasoning matches it", () => {
    expect(captureEffort({ thinkingLevel: "low", reasoning: "low" }).reasoning_effort).toBe("low");
  });

  it("maps the adaptive run level to medium", () => {
    expect(captureEffort({ thinkingLevel: "adaptive" }).reasoning_effort).toBe("medium");
  });

  it("maps an off run level to the provider default effort", () => {
    expect(captureEffort({ thinkingLevel: "off" }).reasoning_effort).toBe("high");
  });

  it("leaves payloads of non-deepseek models untouched", () => {
    const payload = captureEffort({
      thinkingLevel: "low",
      modelId: "anthropic/claude-sonnet-4.6",
      initialPayload: { model: "anthropic/claude-sonnet-4.6" },
    });
    expect(payload).toEqual({ model: "anthropic/claude-sonnet-4.6" });
  });
});

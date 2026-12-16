import { describe, expect, it, vi } from "vitest";
import type { StreamFn } from "../../../agent-engine/types.js";
import { wrapStreamFnObserveThinkingLevel } from "./attempt.thinking-level.js";

const model = { id: "demo-1" } as Parameters<StreamFn>[0];
const context = { messages: [] } as Parameters<StreamFn>[1];

describe("wrapStreamFnObserveThinkingLevel", () => {
  it("reports the reasoning level of every call, the latest call last", async () => {
    const inner = vi.fn(() => "stream");
    const onReasoning = vi.fn();
    const wrapped = wrapStreamFnObserveThinkingLevel(inner as unknown as StreamFn, onReasoning);

    await wrapped(model, context, { reasoning: "high" } as never);
    await wrapped(model, context, { reasoning: "max" } as never);

    expect(onReasoning.mock.calls).toEqual([["high"], ["max"]]);
  });

  it("reports a call without a reasoning option as undefined", async () => {
    const onReasoning = vi.fn();
    const wrapped = wrapStreamFnObserveThinkingLevel(
      (() => "stream") as unknown as StreamFn,
      onReasoning,
    );

    await wrapped(model, context, {});

    expect(onReasoning).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it("passes the call through untouched", async () => {
    const inner = vi.fn(() => "stream");
    const wrapped = wrapStreamFnObserveThinkingLevel(inner as unknown as StreamFn, () => {});
    const options = { reasoning: "low" as const };

    const result = await wrapped(model, context, options);

    expect(result).toBe("stream");
    expect(inner).toHaveBeenCalledExactlyOnceWith(model, context, options);
  });
});

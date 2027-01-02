import { describe, expect, it } from "vitest";
import { parseEvolutionSignalFacts } from "./signal-record.js";

// The numbers the hard trigger writes into a signal's first line, in either locale, read back
// for the record the runner keeps when the agent dismisses the signal.

describe("parseEvolutionSignalFacts", () => {
  it("reads the zh line", () => {
    expect(
      parseEvolutionSignalFacts(
        "[Evolution Signal] 刚完成的任务涉及 8 次工具调用（5 种），持续 120 秒。",
      ),
    ).toEqual({ toolCalls: 8, uniqueTools: 5, durationSec: 120 });
  });

  it("reads the en line", () => {
    expect(
      parseEvolutionSignalFacts(
        "[Evolution Signal] The completed task involved 8 tool calls (5 unique), lasting 47 seconds. [agent: lambda]",
      ),
    ).toEqual({ toolCalls: 8, uniqueTools: 5, durationSec: 47 });
  });

  it("reads a fractional duration and keeps what it cannot find out of the way", () => {
    expect(
      parseEvolutionSignalFacts(
        "[Evolution Signal] 刚完成的任务涉及 3 次工具调用（3 种），持续 4.2 秒。",
      ),
    ).toEqual({ toolCalls: 3, uniqueTools: 3, durationSec: 4.2 });
    expect(parseEvolutionSignalFacts("System: [2026-05-02] something else")).toEqual({});
    expect(parseEvolutionSignalFacts("")).toEqual({});
  });
});

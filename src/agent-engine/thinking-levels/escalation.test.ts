/**
 * M4 escalation behavior tests (goal criterion 6):
 *   - 2 consecutive tool failures escalate the tier for the next step
 *   - no-frustration runs are unchanged
 *   - at most 2 escalations per run, tiers only ever go up
 *   - capped at the model's top supported level
 *   - through the loop's prepareNextTurn seam (EngineAgent integration)
 */

import type { ToolCall } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { EngineAgent } from "../agent.js";
import {
  createFakeStreamFn,
  createTestTool,
  FAKE_MODEL,
  textResponse,
  toolCallResponse,
} from "../test-helpers/fake-stream.js";
import type { ThinkingCapability } from "./capability.js";
import { ThinkingEscalator } from "./escalation.js";

/** The zai GLM-5.3 family: declared tierMap medium → high, high → max. */
const ZAI_GLM53: ThinkingCapability = {
  provider: "zai",
  modelId: "glm-5.3-flash",
  supportedLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  defaultLevel: "high",
  canTurnOff: false,
  canThink: true,
  source: "catalog",
  rejectedLevels: [],
  tierMap: { low: "low", medium: "high", high: "max" },
};

/** A generic model: no tierMap, conservative ladder. */
const GENERIC: ThinkingCapability = {
  provider: "demo",
  modelId: "demo-1",
  supportedLevels: ["off", "minimal", "low", "medium", "high"],
  defaultLevel: "low",
  canTurnOff: true,
  canThink: true,
  source: "fallback",
  rejectedLevels: [],
};

const failing = (escalator: ThinkingEscalator) => escalator.observeToolResults([{ isError: true }]);
const succeeding = (escalator: ThinkingEscalator) =>
  escalator.observeToolResults([{ isError: false }]);

describe("ThinkingEscalator (tier ladder)", () => {
  it("escalates one tier after 2 consecutive failing tool steps (zai tierMap: low → high)", () => {
    const escalator = new ThinkingEscalator({ capability: ZAI_GLM53 });
    failing(escalator);
    expect(escalator.nextTurnSnapshot("low")).toBeUndefined(); // streak of 1
    failing(escalator);
    const snapshot = escalator.nextTurnSnapshot("low");
    expect(snapshot?.thinkingLevel).toBe("high"); // tierMap: tier medium → wire high
    expect(escalator.state().escalationsUsed).toBe(1);
    expect(escalator.state().consecutiveFailures).toBe(0); // fresh streak required
  });

  it("keeps no-frustration runs unchanged", () => {
    const escalator = new ThinkingEscalator({ capability: ZAI_GLM53 });
    succeeding(escalator);
    succeeding(escalator);
    succeeding(escalator);
    expect(escalator.nextTurnSnapshot("low")).toBeUndefined();
    // A failure sandwiched between successes never reaches the threshold.
    failing(escalator);
    succeeding(escalator);
    failing(escalator);
    expect(escalator.nextTurnSnapshot("low")).toBeUndefined();
    expect(escalator.state().escalationsUsed).toBe(0);
  });

  it("allows at most 2 escalations per run, only ever up", () => {
    const escalator = new ThinkingEscalator({ capability: ZAI_GLM53, threshold: 1 });
    // 1st escalation: tier low → medium (wire high).
    failing(escalator);
    expect(escalator.nextTurnSnapshot("low")?.thinkingLevel).toBe("high");
    // 2nd escalation: tier medium → high (wire max) — the model's top.
    failing(escalator);
    expect(escalator.nextTurnSnapshot("high")?.thinkingLevel).toBe("max");
    // 3rd attempt: budget spent.
    failing(escalator);
    expect(escalator.nextTurnSnapshot("max")).toBeUndefined();
    expect(escalator.state().escalationsUsed).toBe(2);
  });

  it("never escalates from a model already at its top level", () => {
    const escalator = new ThinkingEscalator({ capability: ZAI_GLM53, threshold: 1 });
    failing(escalator);
    expect(escalator.nextTurnSnapshot("max")).toBeUndefined();
    expect(escalator.nextTurnSnapshot("xhigh")).toBeUndefined();
    // And never turns thinking on for a user who asked for none.
    expect(escalator.nextTurnSnapshot("off")).toBeUndefined();
  });

  it("respects the model's supported ladder without a tierMap (only up)", () => {
    // Ladder with a hole: medium unsupported. From low, tier medium maps to
    // the unsupported pi "medium" — the nearest supported level strictly
    // above low is high.
    const narrow: ThinkingCapability = {
      ...GENERIC,
      supportedLevels: ["off", "low", "high"],
    };
    const escalator = new ThinkingEscalator({ capability: narrow, threshold: 1 });
    failing(escalator);
    expect(escalator.nextTurnSnapshot("low")?.thinkingLevel).toBe("high");
  });

  it("gives up when nothing supported sits above the current level", () => {
    const capped: ThinkingCapability = { ...GENERIC, supportedLevels: ["off", "low"] };
    const escalator = new ThinkingEscalator({ capability: capped, threshold: 1 });
    failing(escalator);
    expect(escalator.nextTurnSnapshot("low")).toBeUndefined();
    expect(escalator.state().escalationsUsed).toBe(0);
  });

  it("reads the starting tier through the model's tierMap (GLM-5.3 medium runs at pi high)", () => {
    // Tier medium is sent as pi "high". Reading the tier off the level name
    // alone would call it the top tier, and the run could never escalate.
    const escalator = new ThinkingEscalator({ capability: ZAI_GLM53 });
    failing(escalator);
    failing(escalator);
    expect(escalator.nextTurnSnapshot("high")?.thinkingLevel).toBe("max"); // tier high → wire max
    expect(escalator.state().escalationsUsed).toBe(1);
    // The top tier now: a fresh failure streak has nowhere to go.
    failing(escalator);
    failing(escalator);
    expect(escalator.nextTurnSnapshot("max")).toBeUndefined();
  });

  it("reads the tier off the level name on a model without a tierMap", () => {
    const escalator = new ThinkingEscalator({ capability: GENERIC, threshold: 1 });
    failing(escalator);
    expect(escalator.nextTurnSnapshot("minimal")?.thinkingLevel).toBe("medium"); // tier low
    failing(escalator);
    expect(escalator.nextTurnSnapshot("medium")?.thinkingLevel).toBe("high"); // tier medium
    failing(escalator);
    expect(escalator.nextTurnSnapshot("high")).toBeUndefined(); // tier high
  });
});

describe("EngineAgent × ThinkingEscalator (prepareNextTurn seam)", () => {
  const boomCall = (id: string): ToolCall => ({
    type: "toolCall",
    id,
    name: "boom",
    arguments: {},
  });
  const boom = createTestTool("boom", async () => {
    throw new Error("boom");
  });

  async function runEscalation(params: {
    thinkingEscalator: ThinkingEscalator | undefined;
    thinkingLevel?: "low" | "high";
  }) {
    const fake = createFakeStreamFn([
      toolCallResponse([boomCall("call_1")]),
      toolCallResponse([boomCall("call_2")]),
      textResponse("gave up"),
    ]);
    const agent = new EngineAgent({
      initialState: {
        model: FAKE_MODEL,
        systemPrompt: "S",
        tools: [boom],
        thinkingLevel: params.thinkingLevel ?? "low",
      },
      streamFn: fake.streamFn,
      thinkingEscalator: params.thinkingEscalator,
    });
    await agent.prompt("do the thing");
    return fake.calls.map((call) => call.options?.reasoning);
  }

  it("escalates the reasoning level for the next step after 2 failing steps", async () => {
    const reasoning = await runEscalation({
      thinkingEscalator: new ThinkingEscalator({ capability: GENERIC }),
    });
    expect(reasoning).toEqual(["low", "low", "medium"]);
  });

  it("escalates a tierMap model that starts on the medium tier (pi high) to the top", async () => {
    // GLM-5.3 sends tier medium as pi "high": the tier comes from the model's
    // tierMap, so the run still has a tier to escalate to.
    const reasoning = await runEscalation({
      thinkingEscalator: new ThinkingEscalator({ capability: ZAI_GLM53 }),
      thinkingLevel: "high",
    });
    expect(reasoning).toEqual(["high", "high", "max"]);
  });

  it("keeps the reasoning level unchanged without an escalator (flag-off)", async () => {
    const reasoning = await runEscalation({ thinkingEscalator: undefined });
    expect(reasoning).toEqual(["low", "low", "low"]);
  });
});

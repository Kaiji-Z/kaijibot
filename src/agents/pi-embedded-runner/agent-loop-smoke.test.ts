import { describe, it, expect } from "vitest";
import type { AgentTool } from "../../agent-engine/types.js";
import { splitSdkTools } from "./tool-split.js";

// Minimal fake tool that satisfies the AgentTool contract without `as any`.
// `as never` is required because the AgentTool parameters field is a TSchema
// type variable that we do not fully model in tests.
const fakeTool: AgentTool = {
  name: "test_bash",
  label: "Test Bash",
  description: "A test tool",
  parameters: { type: "object", properties: {}, required: [] } as never,
  execute: async () => ({ content: [{ type: "text", text: "ok" }], details: { ok: true } }),
};

describe("agent-loop smoke: tools reach the session", () => {
  it("splitSdkTools puts all tools into customTools, builtInTools is always empty", () => {
    const { builtInTools, customTools } = splitSdkTools({
      tools: [fakeTool] as never,
      sandboxEnabled: false,
    });
    expect(builtInTools).toHaveLength(0);
    expect(customTools.length).toBeGreaterThan(0);
    expect(customTools[0].name).toBe("test_bash");
  });
});

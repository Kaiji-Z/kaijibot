import type { ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { describe, expect, it } from "vitest";
import type { AgentMessage } from "../agent-engine/types.js";
import { chunkMessagesByMaxTokens, splitMessagesByTokenShare } from "./compaction.js";
import { estimateMessageTokens } from "./token-estimation.js";

function makeToolResult(details?: { raw: string }): ToolResultMessage<{ raw: string }> {
  return {
    role: "toolResult",
    toolCallId: "call_1",
    toolName: "browser",
    isError: false,
    content: [{ type: "text", text: "ok" }],
    ...(details ? { details } : {}),
    timestamp: 1,
  };
}

describe("compaction token accounting sanitization", () => {
  it("does not count toolResult.details in per-message token estimates", () => {
    const toolResult = makeToolResult({ raw: "x".repeat(50_000) });

    // 50,000 characters would be ~12,500 tokens if the details were read.
    expect(estimateMessageTokens(toolResult)).toBe(estimateMessageTokens(makeToolResult()));

    // Both messages are tiny to the estimator, so they share one chunk even
    // with a 16-token budget; counted details would split them.
    const messages: AgentMessage[] = [toolResult, { role: "user", content: "next", timestamp: 2 }];

    splitMessagesByTokenShare(messages, 2);
    const chunks = chunkMessagesByMaxTokens(messages, 16);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toHaveLength(2);
  });
});

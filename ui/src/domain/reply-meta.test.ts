import { describe, expect, it } from "vitest";
import type { ChatMessageRow } from "../rpc/chat.ts";
import { displayThinkingLevel, replyMetaOf } from "./reply-meta.ts";

// The per-reply metadata line (Control UI ⓘ): what a reply's own model calls say about the
// reply — the model, the thinking level its last call ran at, the calls' token spend (a tool
// loop included: those calls are the same reply still working), and the context that last
// call left the session at. Delivery mirrors (provider "kaijibot", zeroed usage) and rows
// without the field stay out; old rows simply omit the line's parts.

const assistantRow = (over: Partial<ChatMessageRow> & { text?: string }): ChatMessageRow => ({
  role: "assistant",
  content: [{ type: "text", text: over.text ?? "结论" }],
  timestamp: 100,
  ...over,
});

describe("replyMetaOf", () => {
  it("sums the reply's usage across its model calls", () => {
    const meta = replyMetaOf([
      {
        role: "user",
        content: [{ type: "text", text: "9.9 和 9.11 哪个大" }],
        timestamp: 50,
      },
      assistantRow({
        stopReason: "toolUse",
        provider: "zai",
        model: "glm-5.4",
        timestamp: 100,
        usage: { input: 300, output: 40, cacheRead: 2000, cacheWrite: 100, totalTokens: 2440 },
      }),
      { role: "toolResult", content: "42", timestamp: 150, toolCallId: "c1" },
      assistantRow({
        stopReason: "stop",
        provider: "zai",
        model: "glm-5.4",
        timestamp: 200,
        usage: {
          input: 400,
          output: 520,
          cacheRead: 11200,
          cacheWrite: 0,
          totalTokens: 12120,
          cost: { input: 0.001, output: 0.02, total: 0.021 },
        },
      }),
    ]);
    expect(meta?.inputTokens).toBe(700);
    expect(meta?.outputTokens).toBe(560);
    expect(meta?.cacheReadTokens).toBe(13200);
    expect(meta?.costUsd).toBeCloseTo(0.021, 6);
    // Context is the LAST call's prompt snapshot (input + cacheRead + cacheWrite), not a
    // sum across calls — the same reading the TUI's /status line uses.
    expect(meta?.contextTokens).toBe(11600);
  });

  it("reads the model and thinking level off the reply's own row", () => {
    const meta = replyMetaOf([
      assistantRow({
        stopReason: "toolUse",
        provider: "zai",
        model: "glm-5.4",
        thinkingLevel: "medium",
        timestamp: 100,
        usage: { input: 100, output: 10 },
      }),
      assistantRow({
        stopReason: "stop",
        provider: "zai",
        model: "glm-5.4-air",
        thinkingLevel: "high",
        timestamp: 200,
        usage: { input: 120, output: 30 },
      }),
    ]);
    expect(meta?.model).toBe("glm-5.4-air");
    expect(meta?.provider).toBe("zai");
    expect(meta?.thinkingLevel).toBe("high");
  });

  it("skips delivery-mirror rows entirely", () => {
    const meta = replyMetaOf([
      assistantRow({
        stopReason: "stop",
        provider: "zai",
        model: "glm-5.4",
        thinkingLevel: "high",
        timestamp: 200,
        usage: { input: 400, output: 520, cacheRead: 0, cacheWrite: 0 },
      }),
      // The gateway's own mirror of a delivered reply (appendAssistantMessageToSession…).
      assistantRow({
        provider: "kaijibot",
        model: "delivery-mirror",
        timestamp: 250,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      }),
    ]);
    expect(meta?.model).toBe("glm-5.4");
    expect(meta?.inputTokens).toBe(400);
    expect(meta?.outputTokens).toBe(520);
  });

  it("omits parts the rows do not carry and returns undefined when they say nothing", () => {
    expect(replyMetaOf([{ role: "user", content: "hi", timestamp: 1 }])).toBeUndefined();
    // A reply whose rows predate every field: no line at all, not an empty footer. A bare
    // provider is nothing to show either — it is named with the model it served.
    expect(replyMetaOf([assistantRow({ stopReason: "stop", timestamp: 100 })])).toBeUndefined();
    expect(replyMetaOf([assistantRow({ provider: "zai" })])).toBeUndefined();
    expect(replyMetaOf([assistantRow({ model: "glm-5.4" })])).toEqual({ model: "glm-5.4" });
  });

  it("reads a reply a vendor's own agent gave as it is: the backend is the provider, the model is the one its agent stated", () => {
    // C2: an ACP turn is written with the backend as the provider and the model as the agent
    // states it; a subscription quota has no per-token cost.
    const meta = replyMetaOf([
      assistantRow({
        stopReason: "stop",
        provider: "antigravity",
        model: "gemini-4-carbon-low",
        timestamp: 100,
        usage: {
          input: 26153,
          output: 47,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 26200,
          cost: { input: 0, output: 0, total: 0 },
        },
      }),
    ]);
    expect(meta).toMatchObject({
      provider: "antigravity",
      model: "gemini-4-carbon-low",
      inputTokens: 26153,
      outputTokens: 47,
      costUsd: 0,
    });
    // The row carries no thinking level: the line leaves the part out.
    expect(meta?.thinkingLevel).toBeUndefined();
  });

  it("prefers responseModel when the provider names a different answerer", () => {
    const meta = replyMetaOf([
      assistantRow({
        provider: "openrouter",
        model: "a/model-id",
        responseModel: "real/model",
        timestamp: 100,
      }),
    ]);
    expect(meta?.model).toBe("real/model");
  });
});

describe("displayThinkingLevel", () => {
  it("maps pi's ladder to the user-facing spelling", () => {
    expect(displayThinkingLevel("max")).toBe("xhigh");
    expect(displayThinkingLevel("high")).toBe("high");
    expect(displayThinkingLevel("off")).toBe("off");
    expect(displayThinkingLevel(undefined)).toBeUndefined();
  });
});

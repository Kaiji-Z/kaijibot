import { describe, expect, it } from "vitest";
import {
  ESTIMATED_IMAGE_TOKENS,
  estimateMessageTokens,
  estimateTextTokens,
} from "./token-estimation.js";
import type { AgentMessage } from "./types.js";

describe("token-estimation", () => {
  it("returns 0 for empty string", () => {
    expect(estimateTextTokens("")).toBe(0);
  });

  it("matches chars/4 for pure ASCII text", () => {
    expect(estimateTextTokens("hello world")).toBe(Math.ceil(11 / 4));
    expect(estimateTextTokens("a".repeat(400))).toBe(100);
  });

  it("estimates Chinese text at ~1.5 chars per token", () => {
    const text = "你好世界测试"; // 6 CJK chars
    expect(estimateTextTokens(text)).toBe(Math.ceil(6 / 1.5));
  });

  it("estimates mixed Chinese, English, punctuation, and JSON", () => {
    // 4 CJK ideographs (你好世界) + 2 fullwidth punctuation (：！) + 14 ASCII chars
    const text = "Hello 你好：World 世界！";
    expect(estimateTextTokens(text)).toBe(
      Math.ceil(4 / 1.5) + Math.ceil(2 / 1.5) + Math.ceil(12 / 4),
    );
  });

  it("estimates Japanese kana and Korean hangul in the CJK-adjacent bucket", () => {
    expect(estimateTextTokens("こんにちは")).toBe(Math.ceil(5 / 1.5));
    expect(estimateTextTokens("안녕하세요")).toBe(Math.ceil(5 / 1.5));
  });

  it("estimates AgentMessage across roles including images and tool calls", () => {
    const userMsg = {
      role: "user",
      content: [
        { type: "text", text: "请看这张图" },
        { type: "image", data: "base64", mimeType: "image/png" },
      ],
      timestamp: 0,
    } as unknown as AgentMessage;
    expect(estimateMessageTokens(userMsg)).toBe(Math.ceil(5 / 1.5) + ESTIMATED_IMAGE_TOKENS);

    const assistantMsg = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "思考中" },
        { type: "text", text: "结果如下" },
        { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.txt" } },
      ],
      timestamp: 0,
    } as unknown as AgentMessage;
    expect(estimateMessageTokens(assistantMsg)).toBe(
      estimateTextTokens("思考中") +
        estimateTextTokens("结果如下") +
        estimateTextTokens('read{"path":"a.txt"}'),
    );

    const summaryMsg = {
      role: "compactionSummary",
      summary: "摘要内容 summary",
      tokensBefore: 1000,
      timestamp: 0,
    } as unknown as AgentMessage;
    expect(estimateMessageTokens(summaryMsg)).toBe(estimateTextTokens("摘要内容 summary"));
  });
});

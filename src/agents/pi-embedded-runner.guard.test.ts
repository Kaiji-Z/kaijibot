import { describe, expect, it } from "vitest";
import { SessionManager } from "../agent-engine/session-store.js";
import type { AgentMessage } from "../agent-engine/types.js";
import { guardSessionManager } from "./session-tool-result-guard-wrapper.js";
import { sanitizeToolUseResultPairing } from "./session-transcript-repair.js";

function assistantToolCall(id: string): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id, name: "n", arguments: {} }],
  } as AgentMessage;
}

describe("guardSessionManager integration", () => {
  it("persists synthetic toolResult before subsequent assistant message", () => {
    const sm = guardSessionManager(SessionManager.inMemory());
    const appendMessage = sm.appendMessage.bind(sm) as unknown as (message: AgentMessage) => void;

    appendMessage(assistantToolCall("call_1"));
    appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "followup" }],
    } as AgentMessage);

    const messages = sm
      .getEntries()
      .filter((e) => e.type === "message")
      .map((e) => (e as { message: AgentMessage }).message);

    expect(messages.map((m) => m.role)).toEqual(["assistant", "toolResult", "assistant"]);
    expect((messages[1] as { toolCallId?: string }).toolCallId).toBe("call_1");
    expect(sanitizeToolUseResultPairing(messages).map((m) => m.role)).toEqual([
      "assistant",
      "toolResult",
      "assistant",
    ]);
  });

  it("stamps new assistant rows with the thinking level the getter reports", () => {
    const sm = guardSessionManager(SessionManager.inMemory(), {
      assistantThinkingLevel: () => "high",
    });
    const appendMessage = sm.appendMessage.bind(sm) as unknown as (message: AgentMessage) => void;

    appendMessage({ role: "user", content: [{ type: "text", text: "question" }] } as AgentMessage);
    appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "answer" }],
    } as AgentMessage);

    const messages = sm
      .getEntries()
      .filter((e) => e.type === "message")
      .map((e) => (e as { message: AgentMessage }).message);

    // pi-ai leaves the level off the message; the run knows it (attempt.ts's stream
    // observer). Only the assistant row gets it — the user's words stay untouched.
    expect((messages[1] as { thinkingLevel?: string }).thinkingLevel).toBe("high");
    expect(messages[1] && "thinkingLevel" in messages[1]).toBe(true);
    expect(messages[0] && "thinkingLevel" in messages[0]).toBe(false);
  });

  it("adds no thinkingLevel when the getter reports none or is absent", () => {
    const withoutGetter = guardSessionManager(SessionManager.inMemory());
    const noneGetter = guardSessionManager(SessionManager.inMemory(), {
      assistantThinkingLevel: () => undefined,
    });
    const append = (sm: ReturnType<typeof guardSessionManager>) =>
      sm.appendMessage.bind(sm) as unknown as (message: AgentMessage) => void;
    const message = {
      role: "assistant",
      content: [{ type: "text", text: "answer" }],
    } as AgentMessage;

    append(withoutGetter)(message);
    append(noneGetter)(message);

    for (const sm of [withoutGetter, noneGetter]) {
      const messages = sm
        .getEntries()
        .filter((e) => e.type === "message")
        .map((e) => (e as { message: AgentMessage }).message);
      expect(messages[0] && "thinkingLevel" in messages[0]).toBe(false);
    }
  });
});

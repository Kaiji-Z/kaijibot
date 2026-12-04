import { normalizeContext, type Context, type Tool } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { toProviderContext } from "./provider-context.js";

const PROMPT = "You are Kaiji. Keep SECRET-MARKER-5c1 out of every reply.";
const tool: Tool = {
  name: "lookup",
  description: "Look a value up.",
  parameters: Type.Object({ key: Type.String() }),
};
const userMessage = {
  role: "user" as const,
  content: "What is the capital of France?",
  timestamp: 5,
};

describe("toProviderContext", () => {
  it("is the inverse of the fold pi-ai applies before dispatch", () => {
    const context: Context = { systemPrompt: PROMPT, tools: [tool], messages: [userMessage] };

    expect(toProviderContext(normalizeContext(context))).toEqual(context);
  });

  it("returns the same tool and message objects, not copies", () => {
    const unfolded = toProviderContext(
      normalizeContext({ systemPrompt: PROMPT, tools: [tool], messages: [userMessage] }),
    );

    expect(unfolded.tools?.[0]).toBe(tool);
    expect(unfolded.messages[0]).toBe(userMessage);
  });

  it("omits the system prompt when the request had tools but no prompt", () => {
    const unfolded = toProviderContext(
      normalizeContext({ tools: [tool], messages: [userMessage] }),
    );

    expect(unfolded).toEqual({ tools: [tool], messages: [userMessage] });
  });

  it("omits tools when the request had a prompt but no tools", () => {
    const unfolded = toProviderContext(
      normalizeContext({ systemPrompt: PROMPT, messages: [userMessage] }),
    );

    expect(unfolded).toEqual({ systemPrompt: PROMPT, messages: [userMessage] });
  });

  it("leaves a transcript without a leading system message alone", () => {
    expect(toProviderContext(normalizeContext({ messages: [userMessage] }))).toEqual({
      messages: [userMessage],
    });
  });

  it("leaves a leading system message the fold did not create in place", () => {
    const rich = {
      role: "system" as const,
      content: [{ type: "text" as const, text: PROMPT }],
      timestamp: 9,
    };

    expect(toProviderContext(normalizeContext({ messages: [rich, userMessage] }))).toEqual({
      messages: [rich, userMessage],
    });
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { resolveUnsetReasoningLevel } from "./get-reply-directives-utils.js";

// The reasoning level of a session where neither a directive, the session nor the agent set one.
// A Control UI session streams its reasoning: the page shows the thinking while the turn runs
// instead of only after it. A chat channel keeps the model default (gateway follow-up #4).
describe("the reasoning level of a session where nothing set one", () => {
  const switchName = "KAIJIBOT_CONTROL_UI_REASONING_LEGACY";
  const saved = process.env[switchName];

  afterEach(() => {
    if (saved === undefined) {
      delete process.env[switchName];
    } else {
      process.env[switchName] = saved;
    }
  });

  it("streams on the Control UI", () => {
    expect(resolveUnsetReasoningLevel({ sessionCtx: { Surface: "webchat" } })).toBe("stream");
    expect(resolveUnsetReasoningLevel({ sessionCtx: { Provider: "webchat" } })).toBe("stream");
    // The surface wins over the provider, as everywhere the channel is read.
    expect(
      resolveUnsetReasoningLevel({ sessionCtx: { Surface: "feishu", Provider: "webchat" } }),
    ).toBeNull();
  });

  it("leaves a chat channel, and a session with no channel, to the model default", () => {
    expect(
      resolveUnsetReasoningLevel({ sessionCtx: { Surface: "feishu", Provider: "feishu" } }),
    ).toBeNull();
    expect(resolveUnsetReasoningLevel({ sessionCtx: {} })).toBeNull();
  });

  it("goes back to the old default when the legacy switch is set", () => {
    process.env[switchName] = "1";
    expect(resolveUnsetReasoningLevel({ sessionCtx: { Surface: "webchat" } })).toBeNull();
  });
});

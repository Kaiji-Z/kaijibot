import { describe, expect, it } from "vitest";
import { createReplyPrefixContext } from "./reply-prefix.js";

describe("createReplyPrefixContext", () => {
  it("records the level the final answer was produced at on the context the prefix reads", () => {
    const bundle = createReplyPrefixContext({ cfg: {} as never, agentId: "main" });

    bundle.onModelSelected({ provider: "zai", model: "glm-5.3-flash", thinkLevel: "high" });
    expect(bundle.responsePrefixContextProvider()).toMatchObject({
      provider: "zai",
      thinkingLevel: "high",
    });
    expect(bundle.responsePrefixContextProvider().thinkLevelFinal).toBeUndefined();

    // In-run escalation: the answer came at another level than the run started with.
    bundle.onRunMeta({ thinkLevelFinal: "xhigh" });

    expect(bundle.responsePrefixContextProvider().thinkLevelFinal).toBe("xhigh");
    expect(bundle.responsePrefixContextProvider().thinkingLevel).toBe("high");
  });

  it("drops the previous run's final level when the next run selects a model", () => {
    const bundle = createReplyPrefixContext({ cfg: {} as never, agentId: "main" });

    bundle.onModelSelected({ provider: "zai", model: "glm-5.3-flash", thinkLevel: "high" });
    bundle.onRunMeta({ thinkLevelFinal: "xhigh" });
    bundle.onModelSelected({ provider: "zai", model: "glm-5.3-flash", thinkLevel: "low" });

    expect(bundle.responsePrefixContextProvider()).toMatchObject({
      thinkingLevel: "low",
    });
    expect(bundle.responsePrefixContextProvider().thinkLevelFinal).toBeUndefined();
  });

  it("keeps the context as it is when the run reports no level", () => {
    const bundle = createReplyPrefixContext({ cfg: {} as never, agentId: "main" });

    bundle.onModelSelected({ provider: "zai", model: "glm-5.3-flash", thinkLevel: "low" });
    bundle.onRunMeta({});

    expect(bundle.responsePrefixContextProvider()).toMatchObject({ thinkingLevel: "low" });
    expect(bundle.responsePrefixContextProvider().thinkLevelFinal).toBeUndefined();
  });
});

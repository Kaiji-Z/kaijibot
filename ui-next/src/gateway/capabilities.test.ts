import { describe, expect, it } from "vitest";
import { detectCapabilities } from "./capabilities.ts";

const BASELINE_METHODS = ["agents.list", "sessions.list", "chat.send", "health"];

describe("detectCapabilities", () => {
  it("a gateway without the coordination methods runs with all three off", () => {
    expect(detectCapabilities([...BASELINE_METHODS, "coordination.get"])).toEqual({
      attention: false,
      coordination: true,
      handoff: false,
    });
    expect(detectCapabilities(BASELINE_METHODS)).toEqual({
      attention: false,
      coordination: false,
      handoff: false,
    });
  });

  it("recognises the methods of a gateway that has them", () => {
    expect(
      detectCapabilities([
        ...BASELINE_METHODS,
        "attention.list",
        "coordination.get",
        "bots.handoff",
      ]),
    ).toEqual({ attention: true, coordination: true, handoff: true });
  });

  it("treats a missing method list as an old gateway", () => {
    expect(detectCapabilities(undefined)).toEqual({
      attention: false,
      coordination: false,
      handoff: false,
    });
    expect(detectCapabilities(null)).toEqual({
      attention: false,
      coordination: false,
      handoff: false,
    });
  });
});

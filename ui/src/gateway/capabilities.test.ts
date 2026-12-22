import { describe, expect, it } from "vitest";
import { detectCapabilities } from "./capabilities.ts";

const BASELINE_METHODS = ["agents.list", "sessions.list", "chat.send", "health"];

describe("detectCapabilities", () => {
  it("a gateway without the coordination method runs with it off", () => {
    expect(detectCapabilities([...BASELINE_METHODS, "coordination.get"])).toEqual({
      attention: false,
      coordination: true,
    });
    expect(detectCapabilities(BASELINE_METHODS)).toEqual({
      attention: false,
      coordination: false,
    });
  });

  it("recognises the methods of a gateway that has them", () => {
    expect(detectCapabilities([...BASELINE_METHODS, "attention.list", "coordination.get"])).toEqual(
      { attention: true, coordination: true },
    );
  });

  it("treats a missing method list as an old gateway", () => {
    expect(detectCapabilities(undefined)).toEqual({ attention: false, coordination: false });
    expect(detectCapabilities(null)).toEqual({ attention: false, coordination: false });
  });
});

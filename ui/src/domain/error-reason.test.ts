import { describe, expect, it } from "vitest";
import { errorReasonText } from "./error-reason.ts";

// N4 (.goal/SPEC-needs-you-activity.md §3): what a store keeps of a failed request — the raw
// reason as one line, without the engine's class names in front of it.

describe("errorReasonText", () => {
  it("drops the Error: prefix, however many times the engine put it there", () => {
    expect(errorReasonText(new Error("Error: boom"))).toBe("boom");
    expect(errorReasonText(new Error("plain"))).toBe("plain");
  });

  it("drops an error class's own name — seen in the lab as 「没拿到清单：GatewayRequestError: …」", () => {
    class GatewayRequestError extends Error {
      constructor(message: string) {
        super(message);
        this.name = "GatewayRequestError";
      }
    }
    expect(errorReasonText(new GatewayRequestError("清单读不出来"))).toBe("清单读不出来");
    expect(errorReasonText(new TypeError("x is not a function"))).toBe("x is not a function");
  });

  it("keeps a colon that is part of the message", () => {
    expect(errorReasonText("HTTP 429: too many requests")).toBe("HTTP 429: too many requests");
    expect(errorReasonText("错误：清单读不出来")).toBe("错误：清单读不出来");
  });

  it("is one line, and not longer than a card can hold", () => {
    expect(errorReasonText(new Error("a\n  b\tc"))).toBe("a b c");
    const long = errorReasonText(new Error("x".repeat(500)));
    expect(long.length).toBe(161);
    expect(long.endsWith("…")).toBe(true);
  });
});

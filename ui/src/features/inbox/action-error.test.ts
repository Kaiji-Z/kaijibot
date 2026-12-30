import { describe, expect, it } from "vitest";
import type { StepTranslator } from "../../domain/run-steps.ts";
import { GatewayRequestError } from "../../gateway/gateway.ts";
import { describeActionError } from "./action-error.ts";

// N4 (.goal/SPEC-needs-you-activity.md §3): an action that fails is said in the reader's words
// first — what happened — and the raw reason after it, never the raw reason alone.

const en: StepTranslator = (key: string, vars?: Record<string, string>) => {
  const table: Record<string, string> = {
    "error.actionFailed": `It didn't go through. ${vars?.reason ?? ""}`,
    "error.gatewayRefused": `The gateway refused it: ${vars?.reason ?? ""}`,
    "error.notConnected": "Not connected to the gateway — it was not sent.",
    "error.unknown": `Something went wrong: ${vars?.reason ?? ""}`,
  };
  return table[key] ?? key;
};

describe("describeActionError", () => {
  it("a refusal from the gateway names it as one, with the gateway's own words after", () => {
    expect(
      describeActionError(
        new GatewayRequestError({ code: "INVALID_REQUEST", message: "approval not found" }),
        en,
      ),
    ).toBe("It didn't go through. The gateway refused it: approval not found");
  });

  it("no connection is said as that — the action was not sent", () => {
    expect(describeActionError(new Error("gateway not connected"), en)).toBe(
      "It didn't go through. Not connected to the gateway — it was not sent.",
    );
    expect(describeActionError(new TypeError("Failed to fetch"), en)).toBe(
      "It didn't go through. Not connected to the gateway — it was not sent.",
    );
  });

  it("anything else is an error, with its words after the Error: prefix is dropped", () => {
    expect(describeActionError(new Error("Error: boom"), en)).toBe(
      "It didn't go through. Something went wrong: boom",
    );
    expect(describeActionError("plain boom", en)).toBe(
      "It didn't go through. Something went wrong: plain boom",
    );
  });

  it("a long reason is cut, not wrapped whole over the card", () => {
    const long = new Error("x".repeat(500));
    expect(describeActionError(long, en).length).toBeLessThan(260);
  });
});

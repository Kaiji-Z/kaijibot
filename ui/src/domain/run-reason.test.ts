import { describe, expect, it } from "vitest";
import { RUN_PROMPT_OPENERS } from "../../../src/shared/system-event-turn.js";
import { isRunReason, REASON_LABEL_KEY, systemTurnOf } from "./run-reason.ts";

// D3 (.goal/SPEC-needs-you-activity.md §3): a turn the gateway started itself is told by its
// reason, and the away summary leaves it out. Every opener the shared module knows is labelled
// here — a new one fails this test until it has a label.

const stamped = (prompt: string) =>
  `System: [Thu 2026-12-31 20:00:00 GMT+8] heartbeat due\n\n${prompt}`;

describe("systemTurnOf", () => {
  it("every prompt the gateway writes for itself has a reason", () => {
    for (const opener of RUN_PROMPT_OPENERS) {
      expect(
        systemTurnOf(stamped(`${opener}\nmore\n\nCurrent time: x`))?.reason,
        opener,
      ).toBeTruthy();
    }
  });

  it("a heartbeat a config overrode is known by its appended time line; events alone carry no reason", () => {
    expect(
      systemTurnOf(stamped("Anything the config says\n\nCurrent time: 2026-12-31 20:00")),
    ).toEqual({
      reason: "heartbeat",
    });
    expect(systemTurnOf("System: [Thu 2026-12-31 20:00:00 GMT+8] heartbeat due")).toEqual({
      reason: null,
    });
  });

  it("a person's turn is never a system turn — with or without words, behind queued events or not", () => {
    expect(systemTurnOf("帮我看下 README")).toBeNull();
    expect(systemTurnOf("Read HEARTBEAT.md if it exists 这句提示词是什么意思")).toBeNull();
    expect(systemTurnOf("System: [t] an event\n帮我看下 README")).toBeNull();
    expect(systemTurnOf("")).toBeNull();
    expect(isRunReason("cron")).toBe(true);
    expect(isRunReason("nope")).toBe(false);
    expect(Object.keys(REASON_LABEL_KEY)).toHaveLength(5);
  });
});

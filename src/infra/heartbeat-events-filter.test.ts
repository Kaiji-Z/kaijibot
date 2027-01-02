import { describe, expect, it } from "vitest";
import {
  buildCronEventPrompt,
  buildEvolutionEventPrompt,
  buildExecEventPrompt,
  isCronSystemEvent,
  isExecCompletionEvent,
} from "./heartbeat-events-filter.js";

describe("heartbeat event prompts", () => {
  it.each([
    {
      name: "builds user-relay cron prompt by default",
      events: ["Cron: rotate logs"],
      expected: ["Cron: rotate logs", "Please relay this reminder to the user"],
      unexpected: ["Handle this reminder internally", "Reply HEARTBEAT_OK."],
    },
    {
      name: "builds internal-only cron prompt when delivery is disabled",
      events: ["Cron: rotate logs"],
      opts: { deliverToUser: false },
      expected: ["Cron: rotate logs", "Handle this reminder internally"],
      unexpected: ["Please relay this reminder to the user"],
    },
    {
      name: "falls back to bare heartbeat reply when cron content is empty",
      events: ["", "   "],
      expected: ["Reply HEARTBEAT_OK."],
      unexpected: ["Handle this reminder internally"],
    },
    {
      name: "uses internal empty-content fallback when delivery is disabled",
      events: ["", "   "],
      opts: { deliverToUser: false },
      expected: ["Handle this internally", "HEARTBEAT_OK when nothing needs user-facing follow-up"],
      unexpected: ["Please relay this reminder to the user"],
    },
  ])("$name", ({ events, opts, expected, unexpected }) => {
    const prompt = buildCronEventPrompt(events, opts);
    for (const part of expected) {
      expect(prompt).toContain(part);
    }
    for (const part of unexpected) {
      expect(prompt).not.toContain(part);
    }
  });

  it.each([
    {
      name: "builds user-relay exec prompt by default",
      opts: undefined,
      expected: ["Please relay the command output to the user", "If it failed"],
      unexpected: ["Handle the result internally"],
    },
    {
      name: "builds internal-only exec prompt when delivery is disabled",
      opts: { deliverToUser: false },
      expected: ["Handle the result internally"],
      unexpected: ["Please relay the command output to the user"],
    },
  ])("$name", ({ opts, expected, unexpected }) => {
    const prompt = buildExecEventPrompt(opts);
    for (const part of expected) {
      expect(prompt).toContain(part);
    }
    for (const part of unexpected) {
      expect(prompt).not.toContain(part);
    }
  });
});

describe("heartbeat event classification", () => {
  it.each([
    { value: "exec finished: ok", expected: true },
    { value: "Exec Finished: failed", expected: true },
    { value: "cron finished", expected: false },
  ])("classifies exec completion events for %j", ({ value, expected }) => {
    expect(isExecCompletionEvent(value)).toBe(expected);
  });

  it.each([
    { value: "Cron: rotate logs", expected: true },
    { value: "  Cron: rotate logs  ", expected: true },
    { value: "", expected: false },
    { value: "   ", expected: false },
    { value: "HEARTBEAT_OK", expected: false },
    { value: "heartbeat_ok: already handled", expected: false },
    { value: "heartbeat poll: noop", expected: false },
    { value: "heartbeat wake: noop", expected: false },
    { value: "exec finished: ok", expected: false },
  ])("classifies cron system events for %j", ({ value, expected }) => {
    expect(isCronSystemEvent(value)).toBe(expected);
  });
});

// The evolution heartbeat is the one turn that follows a person's message unasked (a turn with
// three or more tool calls raises the signal), so "not worth a skill" is not news: the agent
// answers HEARTBEAT_OK and nothing reaches the user. Until 2027-01-02 the prompt asked for a
// natural-language reply in every case, and on a vendor's agent — whose own tool calls raise
// the signal on nearly every substantive answer — that was a " evaluated it, not worth saving"
// message after each one (operator's report of that day).
describe("evolution event prompt", () => {
  it("asks for the tool when the pattern is worth a skill, and for silence when it is not — in both languages", () => {
    for (const locale of ["zh", "en"] as const) {
      const prompt = buildEvolutionEventPrompt({ deliverToUser: true }, locale);
      expect(prompt, locale).toContain("evaluate_skill_evolution");
      // Not worth it, or nothing to act with (a vendor's agent has no such tool): the silent token.
      expect(prompt, locale).toContain("HEARTBEAT_OK");
      expect(prompt, locale).not.toMatch(/必须输出|must (?:always )?(?:output|reply|respond)/i);
    }
  });

  it("keeps its first sentence: the display rule tells a heartbeat run by it", () => {
    expect(
      buildEvolutionEventPrompt({ deliverToUser: true }, "zh").startsWith(
        "你收到了一个技能进化信号",
      ),
    ).toBe(true);
    expect(
      buildEvolutionEventPrompt({ deliverToUser: true }, "en").startsWith(
        "You received a skill evolution signal",
      ),
    ).toBe(true);
  });
});

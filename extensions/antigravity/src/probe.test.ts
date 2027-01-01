import { describe, expect, it, vi } from "vitest";
import {
  AGY_PROBE_CACHE_MS,
  AGY_SIGN_IN_RETRY_DELAYS_MS,
  createAntigravityProbe,
  formatAntigravityQuota,
  parseAntigravityUsage,
} from "./probe.ts";
import type { AntigravityRun, AntigravityRunResult } from "./probe.ts";

// The shape `agy usage --output-format json` answers with (agy 1.6.7, 2027-01-01), abridged.
const usageJson = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t56%\t2027-01-04T12:31:31Z\n",
  command: {
    name: "usage",
    data: {
      description: "Within each group, models share a weekly limit and a 5-hour limit.",
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini Neon, Gemini Carbon",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.55730367,
              reset_time: "2027-01-04T12:31:31Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "2027-01-01T13:27:07Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
            },
            { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1 },
          ],
        },
      ],
    },
  },
});

function harness(results: AntigravityRunResult[]) {
  let now = 1_000_000;
  const slept: number[] = [];
  const run = vi.fn<AntigravityRun>(async () => {
    const next = results.shift();
    return next ?? { code: 1, stdout: "", stderr: "" };
  });
  const probe = createAntigravityProbe({
    run,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
    },
  });
  return { probe, run, slept, advance: (ms: number) => (now += ms) };
}

describe("parseAntigravityUsage / formatAntigravityQuota", () => {
  it("reads the groups and their buckets out of agy's answer, and nothing out of a bad one", () => {
    const groups = parseAntigravityUsage(usageJson);
    expect(groups).toEqual([
      {
        name: "Gemini Models",
        buckets: [
          {
            id: "gemini-weekly",
            name: "Weekly Limit Remaining",
            window: "weekly",
            remainingFraction: 0.55730367,
            resetTime: "2027-01-04T12:31:31Z",
          },
          {
            id: "gemini-5h",
            name: "Five Hour Limit Remaining",
            window: "5h",
            remainingFraction: 1,
            resetTime: "2027-01-01T13:27:07Z",
          },
        ],
      },
      {
        name: "Claude and GPT models",
        buckets: [
          {
            id: "3p-weekly",
            name: "Weekly Limit Remaining",
            window: "weekly",
            remainingFraction: 1,
          },
          { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remainingFraction: 1 },
        ],
      },
    ]);
    expect(parseAntigravityUsage("not json")).toBeNull();
    expect(parseAntigravityUsage(JSON.stringify({ status: "ERROR" }))).toBeNull();
    expect(
      formatAntigravityQuota({ readAt: 0, groups: parseAntigravityUsage(usageJson) ?? [] }),
    ).toEqual([
      "Gemini Models: weekly 56% left (resets 2027-01-04T12:31:31Z), 5-hour 100% left (resets 2027-01-01T13:27:07Z)",
      "Claude and GPT models: weekly 100% left, 5-hour 100% left",
    ]);
  });
});

describe("createAntigravityProbe", () => {
  it("asks agy itself whether it is signed in, and keeps the answer for five minutes", async () => {
    const { probe, run, advance } = harness([
      { code: 0, stdout: "Signed in as someone@example.com (Google OAuth).\n", stderr: "" },
      { code: 1, stdout: "", stderr: "Error: not signed in; run 'agy login' to sign in\n" },
    ]);
    expect(await probe.signIn()).toEqual({
      state: "signed-in",
      detail: "Signed in as someone@example.com (Google OAuth).",
    });
    expect(await probe.signIn()).toMatchObject({ state: "signed-in" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(["login", "--status"]);

    advance(AGY_PROBE_CACHE_MS + 1);
    expect(await probe.signIn()).toEqual({
      state: "signed-out",
      detail: "Error: not signed in; run 'agy login' to sign in",
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("retries a probe that could not run at all (150, 250, 400 ms), then says it does not know, and does not cache that", async () => {
    const { probe, run, slept } = harness([
      { code: null, stdout: "", stderr: "", error: "spawn agy ENOENT" },
      { code: null, stdout: "", stderr: "", error: "spawn agy ENOENT" },
      { code: null, stdout: "", stderr: "", error: "spawn agy ENOENT" },
      { code: null, stdout: "", stderr: "", error: "spawn agy ENOENT" },
      { code: 0, stdout: "Signed in as someone@example.com (Google OAuth).\n", stderr: "" },
    ]);
    expect(await probe.signIn()).toEqual({ state: "unknown", detail: "spawn agy ENOENT" });
    expect(slept).toEqual([...AGY_SIGN_IN_RETRY_DELAYS_MS]);
    expect(run).toHaveBeenCalledTimes(4);
    // Not cached: the next probe runs again, and this time agy answers.
    expect(await probe.signIn()).toMatchObject({ state: "signed-in" });
    expect(run).toHaveBeenCalledTimes(5);
  });

  it("reads the quota when asked, keeps it five minutes, and answers null when agy cannot say", async () => {
    const { probe, run, advance } = harness([
      { code: 0, stdout: usageJson, stderr: "" },
      { code: 1, stdout: "", stderr: "Error: not signed in" },
    ]);
    const quota = await probe.quota();
    expect(quota?.groups.map((group) => group.name)).toEqual([
      "Gemini Models",
      "Claude and GPT models",
    ]);
    expect(await probe.quota()).toBe(quota);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(["usage", "--output-format", "json"]);

    advance(AGY_PROBE_CACHE_MS + 1);
    expect(await probe.quota()).toBeNull();
    // A failed read is not kept either.
    expect(await probe.quota()).toBeNull();
    expect(run).toHaveBeenCalledTimes(3);
  });
});

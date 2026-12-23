import { describe, expect, it } from "vitest";
import type { CronJob } from "../types.js";
import { applyJobPatch } from "./jobs.js";

function makeJob(overrides: Partial<CronJob> = {}): CronJob {
  const now = Date.now();
  return {
    id: "job-1",
    name: "test",
    enabled: true,
    createdAtMs: now,
    updatedAtMs: now,
    schedule: { kind: "every", everyMs: 60_000 },
    sessionTarget: "isolated",
    wakeMode: "now",
    payload: { kind: "agentTurn", message: "hello" },
    delivery: { mode: "announce", channel: "telegram", to: "-1001234567890" },
    state: {},
    ...overrides,
  };
}

describe("applyJobPatch delivery merge", () => {
  it("threads explicit delivery threadId patches into delivery", () => {
    const job = makeJob();
    const patch = { delivery: { threadId: "99" } } as Parameters<typeof applyJobPatch>[1];

    applyJobPatch(job, patch);

    expect(job.delivery).toEqual({
      mode: "announce",
      channel: "telegram",
      to: "-1001234567890",
      threadId: "99",
    });
  });
});

describe("applyJobPatch clears what the patch nulls", () => {
  const overrides = {
    model: "zai/glm-5.3-flash",
    thinking: "high",
    timeoutSeconds: 120,
  } as const;

  it("a null model, thinking or timeoutSeconds takes the saved override off; a named one replaces it", () => {
    const job = makeJob({ payload: { kind: "agentTurn", message: "hello", ...overrides } });
    const patch = {
      payload: {
        kind: "agentTurn",
        model: "openai/gpt-5.2",
        thinking: null,
        timeoutSeconds: null,
      },
    } as unknown as Parameters<typeof applyJobPatch>[1];

    applyJobPatch(job, patch);

    expect(job.payload).toEqual({ kind: "agentTurn", message: "hello", model: "openai/gpt-5.2" });
  });

  it("a payload patch without those keys keeps them", () => {
    const job = makeJob({ payload: { kind: "agentTurn", message: "hello", ...overrides } });
    applyJobPatch(job, { payload: { kind: "agentTurn", message: "later" } });
    expect(job.payload).toEqual({ kind: "agentTurn", message: "later", ...overrides });
  });

  it("failureAlert: null goes back to inherit, false turns alerts off, an absent key keeps it", () => {
    const alert = { after: 2, to: "last" };
    const inherit = makeJob({ failureAlert: alert });
    applyJobPatch(inherit, { failureAlert: null });
    expect(inherit.failureAlert).toBeUndefined();

    const off = makeJob({ failureAlert: alert });
    applyJobPatch(off, { failureAlert: false });
    expect(off.failureAlert).toBe(false);

    const kept = makeJob({ failureAlert: alert });
    applyJobPatch(kept, { name: "renamed" });
    expect(kept.failureAlert).toEqual(alert);
  });
});

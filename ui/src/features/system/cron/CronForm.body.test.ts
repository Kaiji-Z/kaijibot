import { describe, expect, it } from "vitest";
import { buildCronJobBody, emptyCronForm, type CronFormState } from "./CronForm.tsx";

// The cron form's request body (gateway follow-up #6, 2026-12-23): an update is a per-key merge
// on the gateway, so a cleared field has to be said explicitly — `null` on the agent-turn
// overrides and on a failure alert back on 「inherit」, `false` on an unticked light context.
// A new job has nothing to clear: a blank is left out there (cron.add refuses `null`).

const form = (over: Partial<CronFormState>): CronFormState => ({
  ...emptyCronForm,
  name: "日报",
  payloadKind: "agentTurn",
  payloadText: "写日报",
  ...over,
});

describe("buildCronJobBody", () => {
  it("a new job leaves a blank override out — there is nothing to clear", () => {
    const { job, errors } = buildCronJobBody(
      form({ payloadModel: " ", failureAlertMode: "inherit" }),
    );
    expect(errors).toEqual({});
    expect(job.payload).toEqual({ kind: "agentTurn", message: "写日报" });
    expect("failureAlert" in job).toBe(false);
  });

  it("an update says a cleared override with null, and a failure alert back on 「inherit」 too", () => {
    const { job } = buildCronJobBody(
      form({ payloadModel: "", payloadThinking: "", timeoutSeconds: "", lightContext: false }),
      { mode: "update" },
    );
    expect(job.payload).toEqual({
      kind: "agentTurn",
      message: "写日报",
      model: null,
      thinking: null,
      timeoutSeconds: null,
      lightContext: false,
    });
    expect(job.failureAlert).toBeNull();
  });

  it("an update keeps a filled override as it is", () => {
    const { job } = buildCronJobBody(
      form({
        payloadModel: " zai/glm-5.3-flash ",
        payloadThinking: "high",
        timeoutSeconds: "120",
        lightContext: true,
        failureAlertMode: "custom",
        failureAlertAfter: "3",
      }),
      { mode: "update" },
    );
    expect(job.payload).toEqual({
      kind: "agentTurn",
      message: "写日报",
      model: "zai/glm-5.3-flash",
      thinking: "high",
      timeoutSeconds: 120,
      lightContext: true,
    });
    expect(job.failureAlert).toEqual({ after: 3, to: "" });
  });

  it("「disabled」 is false on either path", () => {
    expect(buildCronJobBody(form({ failureAlertMode: "disabled" })).job.failureAlert).toBe(false);
    expect(
      buildCronJobBody(form({ failureAlertMode: "disabled" }), { mode: "update" }).job.failureAlert,
    ).toBe(false);
  });
});

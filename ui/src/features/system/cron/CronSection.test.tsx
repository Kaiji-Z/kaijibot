// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=cron"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { CronSection } from "./CronSection.tsx";

// T5.4 acceptance for 系统 › 定时任务: the status strip reads cron.status, the list reads
// cron.list with the enabled filter, the toggle writes cron.update {patch:{enabled}}, 立即运行
// sends cron.run {mode:"force"}, expanding a card loads cron.runs, 新建 opens the form and
// submits cron.add with the built body, and 删除 confirms before cron.remove. Clicks answer
// follow-up frames inside the wait.

let jobs: Array<Record<string, unknown>>;

const baseJobs = (): Array<Record<string, unknown>> => [
  {
    id: "job-1",
    name: "morning brief",
    enabled: true,
    schedule: { kind: "cron", expr: "0 9 * * *" },
    sessionTarget: "main",
    wakeMode: "now",
    payload: { kind: "agentTurn", message: "say good morning", model: "zai/glm-5.1" },
    agentId: "main",
    state: { lastRunStatus: "ok", nextRunAtMs: Date.now() + 600_000 },
  },
  {
    id: "job-2",
    name: "cleanup",
    enabled: false,
    schedule: { kind: "every", everyMs: 3_600_000 },
    sessionTarget: "isolated",
    wakeMode: "next-heartbeat",
    payload: { kind: "systemEvent", text: "tidy up" },
    state: { lastStatus: "error" },
  },
];

const responders = (): Record<string, Responder> => ({
  "cron.status": () => ({ enabled: true, jobs: jobs.length, nextWakeAtMs: Date.now() + 60_000 }),
  "cron.list": (params) => {
    const enabled = params?.enabled;
    const query = typeof params?.query === "string" ? params.query.toLowerCase() : "";
    const filtered = jobs.filter((job) => {
      if (enabled === "enabled" && job.enabled !== true) {
        return false;
      }
      if (enabled === "disabled" && job.enabled === true) {
        return false;
      }
      if (query && !String(job.name).toLowerCase().includes(query)) {
        return false;
      }
      return true;
    });
    return { jobs: filtered, total: filtered.length, hasMore: false, nextOffset: null };
  },
  "cron.update": (params) => {
    const id = String(params?.id ?? "");
    const patch = (params?.patch ?? {}) as Record<string, unknown>;
    jobs = jobs.map((job) => (job.id === id ? { ...job, ...patch } : job));
    return { id };
  },
  "cron.add": (params) => {
    jobs = [...jobs, { ...(params as Record<string, unknown>), id: "job-new" }];
    return { id: "job-new" };
  },
  "cron.runs": () => ({
    entries: [
      {
        ts: 1_700_000_000_000,
        jobId: "job-1",
        status: "ok",
        durationMs: 1200,
        summary: "brief delivered",
        sessionKey: "agent:main:main",
      },
    ],
    total: 1,
    hasMore: false,
  }),
  "cron.remove": (params) => {
    const id = String(params?.id ?? "");
    jobs = jobs.filter((job) => job.id !== id);
    return { removed: true };
  },
  "agents.list": () => ({ agents: [{ id: "main" }, { id: "writer" }], defaultId: "main" }),
  "models.list": () => ({
    models: [
      { provider: "zai", id: "glm-5.3-flash", name: "GLM" },
      { provider: "zai", id: "glm-5.1", name: "GLM 5.1" },
    ],
  }),
  "config.get": () => ({
    exists: true,
    valid: true,
    hash: "h1",
    resolved: { agents: { list: [{ id: "main", bindings: { feishu: {} } }] } },
  }),
});

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
  jobs = baseJobs();
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

const waitAnswered = async (check: () => void): Promise<void> => {
  await waitFor(async () => {
    await rig.answerAll();
    check();
  });
};

describe("CronSection", () => {
  it("renders the strip, filter pills and job cards from cron.list", async () => {
    rig = await SystemRig.start(responders());
    render(<CronSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cron-card-job-1")).toBeDefined();
    });
    expect(screen.getByTestId("cron-strip").textContent).toContain("2");
    expect(screen.getByTestId("cron-card-job-1").textContent).toContain("Daily at 09:00");
    expect(screen.getByTestId("cron-card-job-1").textContent).toContain("zai/glm-5.1");

    fireEvent.click(screen.getByTestId("cron-filter-disabled"));
    await waitAnswered(() => {
      expect(screen.queryByTestId("cron-card-job-1")).toBeNull();
      expect(screen.getByTestId("cron-card-job-2")).toBeDefined();
    });
    expect(rig.frames("cron.list").at(-1)?.params).toMatchObject({ enabled: "disabled" });
  });

  it("toggles a job through cron.update and runs it through cron.run", async () => {
    rig = await SystemRig.start(responders());
    render(<CronSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cron-card-job-1")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("cron-toggle-job-2"));
    await waitAnswered(() => {
      expect(screen.getByTestId("cron-card-job-2")).toBeDefined();
    });
    expect(rig.frames("cron.update").at(-1)?.params).toMatchObject({
      id: "job-2",
      patch: { enabled: true },
    });
    fireEvent.click(screen.getByTestId("cron-card-head-job-1"));
    await rig.settle();
    fireEvent.click(screen.getByTestId("cron-run-job-1"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("cron.run");
    });
    expect(rig.frames("cron.run").at(-1)?.params).toEqual({ id: "job-1", mode: "force" });
  });

  it("expands a card, loads its runs and links the run chat", async () => {
    rig = await SystemRig.start(responders());
    render(<CronSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cron-card-job-1")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("cron-card-head-job-1"));
    await waitAnswered(() => {
      expect(screen.getByTestId("cron-runs-job-1").textContent).toContain("brief delivered");
    });
    expect(rig.frames("cron.runs").at(-1)?.params).toEqual({
      scope: "job",
      id: "job-1",
      limit: 20,
    });
    expect(screen.getByTestId("cron-runs-job-1").textContent).toContain("1200ms");
    expect(screen.getByTestId("cron-runs-job-1").textContent).toContain("open chat");
  });

  it("says each schedule in words on the card, and keeps the expression in the detail", async () => {
    // 2027-01-01, the 系统 page review: 「0 9 * * *」 is how a schedule is written; the card
    // says 「每天 09:00」 / "Daily at 09:00" and keeps the expression a tap away.
    rig = await SystemRig.start(responders());
    render(<CronSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cron-card-job-1")).toBeDefined();
    });
    const head = screen.getByTestId("cron-card-head-job-1");
    expect(head.textContent).toContain("Daily at 09:00");
    expect(head.textContent).not.toContain("0 9 * * *");
    // The expression as written stays one hover away.
    expect(screen.getByTestId("cron-schedule-job-1").getAttribute("title")).toBe("0 9 * * *");
    expect(screen.getByTestId("cron-card-head-job-2").textContent).toContain("Hourly");
    fireEvent.click(head);
    await rig.settle();
    expect(screen.getByTestId("cron-detail-job-1").textContent).toContain("0 9 * * *");
    // Every button here is the 36 px one; the 28 px small size left the page (2027-01-01).
    for (const id of ["cron-refresh", "cron-new", "cron-run-job-1", "cron-edit-job-1"]) {
      expect(screen.getByTestId(id).getAttribute("data-size"), id).toBe("md");
    }
  });

  it("creates a job through the form with the built cron.add body", async () => {
    rig = await SystemRig.start(responders());
    render(<CronSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cron-card-job-1")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("cron-new"));
    await waitFor(() => {
      expect(screen.getByTestId("cron-form")).toBeDefined();
    });
    fireEvent.change(screen.getByTestId("cron-form-name"), { target: { value: "nightly" } });
    fireEvent.change(screen.getByTestId("cron-form-schedule-kind"), {
      target: { value: "cron" },
    });
    fireEvent.change(screen.getByTestId("cron-form-expr"), { target: { value: "0 22 * * *" } });
    fireEvent.change(screen.getByTestId("cron-form-payload"), {
      target: { value: "write the daily digest" },
    });
    fireEvent.change(screen.getByTestId("cron-form-model"), {
      target: { value: "zai/glm-5.1" },
    });
    fireEvent.click(screen.getByTestId("cron-form-submit"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("cron.add");
    });
    const params = rig.frames("cron.add").at(-1)?.params as Record<string, unknown>;
    expect(params).toMatchObject({
      name: "nightly",
      enabled: true,
      schedule: { kind: "cron", expr: "0 22 * * *" },
      // The form now defaults to the gateway's own agentTurn default (isolated — cron/
      // normalize.ts: "NOT current, to avoid token accumulation"); it used to send main.
      sessionTarget: "isolated",
      wakeMode: "now",
      payload: { kind: "agentTurn", message: "write the daily digest", model: "zai/glm-5.1" },
      delivery: { mode: "none" },
    });
    await waitAnswered(() => {
      expect(screen.getByTestId("cron-card-job-new")).toBeDefined();
    });
  });

  it("deletes a job only after the inline confirm", async () => {
    rig = await SystemRig.start(responders());
    render(<CronSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("cron-card-job-2")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("cron-card-head-job-2"));
    await rig.settle();
    fireEvent.click(screen.getByTestId("cron-remove-job-2"));
    await waitFor(() => {
      expect(screen.getByTestId("cron-remove-yes-job-2")).toBeDefined();
    });
    expect(rig.sentMethods()).not.toContain("cron.remove");
    fireEvent.click(screen.getByTestId("cron-remove-yes-job-2"));
    await waitAnswered(() => {
      expect(screen.queryByTestId("cron-card-job-2")).toBeNull();
    });
    expect(rig.frames("cron.remove").at(-1)?.params).toEqual({ id: "job-2" });
  });
});

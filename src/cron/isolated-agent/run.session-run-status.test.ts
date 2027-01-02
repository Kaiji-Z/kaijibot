import { describe, expect, it } from "vitest";
import {
  makeIsolatedAgentTurnJob,
  makeIsolatedAgentTurnParams,
  setupRunCronIsolatedAgentTurnSuite,
} from "./run.suite-helpers.js";
import {
  loadRunCronIsolatedAgentTurn,
  makeCronSession,
  resolveCronSessionMock,
  restoreFastTestEnv,
  runWithModelFallbackMock,
  updateSessionStoreMock,
} from "./run.test-harness.js";

const runCronIsolatedAgentTurn = await loadRunCronIsolatedAgentTurn();

// A cron job's session row is the one the Control UI reads for 「在干活」. Until 2027-01-02 the
// job never wrote the row's run status: the `running` came from the gateway's chat path, which
// writes it off agent events on a best effort, and the job's own outcome never reached the row.
// A production row stayed `running` for three days across two restarts that way. The job owns
// its row now: `running` while it runs, and its own outcome when it ends.

type RunStatusSnapshot = {
  status?: string;
  startedAt?: number;
  endedAt?: number;
  runtimeMs?: number;
  updatedAt?: number;
};

function snapshotEntry(entry: Record<string, unknown>): RunStatusSnapshot {
  const { status, startedAt, endedAt, runtimeMs, updatedAt } = entry as RunStatusSnapshot;
  return JSON.parse(JSON.stringify({ status, startedAt, endedAt, runtimeMs, updatedAt }));
}

function makeRunResult(payloads: Array<Record<string, unknown>>) {
  return {
    result: {
      payloads,
      meta: { agentMeta: { model: "gpt-4", provider: "openai", usage: { input: 10, output: 20 } } },
    },
    provider: "openai",
    model: "gpt-4",
    attempts: [],
  };
}

describe("runCronIsolatedAgentTurn — the job's session row carries its run status", () => {
  setupRunCronIsolatedAgentTurnSuite();

  it("says running while the run is in flight, and done once the run succeeds", async () => {
    const cronSession = makeCronSession();
    resolveCronSessionMock.mockReturnValue(cronSession);

    let midRun: RunStatusSnapshot | undefined;
    runWithModelFallbackMock.mockImplementation(async ({ provider, model, run }) => {
      midRun = snapshotEntry(cronSession.sessionEntry);
      await run(provider, model);
      return makeRunResult([{ text: "digest complete" }]);
    });

    const before = Date.now();
    const result = await runCronIsolatedAgentTurn(
      makeIsolatedAgentTurnParams({ job: makeIsolatedAgentTurnJob() }),
    );
    const after = Date.now();

    expect(result.status).toBe("ok");

    expect(midRun?.status).toBe("running");
    expect(midRun?.startedAt).toBeGreaterThanOrEqual(before);
    expect(midRun?.startedAt).toBeLessThanOrEqual(after);
    expect(midRun?.endedAt).toBeUndefined();
    expect(midRun?.runtimeMs).toBeUndefined();

    const row = snapshotEntry(cronSession.sessionEntry);
    expect(row.status).toBe("done");
    expect(row.startedAt).toBe(midRun?.startedAt);
    expect(row.endedAt).toBeGreaterThanOrEqual(row.startedAt ?? Number.POSITIVE_INFINITY);
    expect(row.endedAt).toBeLessThanOrEqual(after);
    // The run's own length — this run's end minus its start, not days since the row's first run.
    expect(row.runtimeMs).toBe(row.endedAt! - row.startedAt!);
    expect(row.updatedAt).toBe(row.endedAt);
  });

  it("ends as failed when the run throws", async () => {
    const cronSession = makeCronSession();
    resolveCronSessionMock.mockReturnValue(cronSession);
    runWithModelFallbackMock.mockRejectedValueOnce(new Error("LLM provider timeout"));

    const result = await runCronIsolatedAgentTurn(
      makeIsolatedAgentTurnParams({ job: makeIsolatedAgentTurnJob() }),
    );

    expect(result.status).toBe("error");
    const row = snapshotEntry(cronSession.sessionEntry);
    expect(row.status).toBe("failed");
    expect(typeof row.endedAt).toBe("number");
    expect(typeof row.runtimeMs).toBe("number");
  });

  it("ends as failed when the agent returned an error payload", async () => {
    const cronSession = makeCronSession();
    resolveCronSessionMock.mockReturnValue(cronSession);
    runWithModelFallbackMock.mockResolvedValueOnce(
      makeRunResult([{ isError: true, text: "📝 Edit: index.md failed" }]),
    );

    const result = await runCronIsolatedAgentTurn(
      makeIsolatedAgentTurnParams({ job: makeIsolatedAgentTurnJob() }),
    );

    expect(result.status).toBe("error");
    expect(snapshotEntry(cronSession.sessionEntry).status).toBe("failed");
  });

  it("ends as timeout when the job's abort signal fired", async () => {
    const cronSession = makeCronSession();
    resolveCronSessionMock.mockReturnValue(cronSession);
    const abortController = new AbortController();
    runWithModelFallbackMock.mockImplementationOnce(async ({ provider, model, run }) => {
      abortController.abort("cron: job execution timed out");
      await run(provider, model);
      return makeRunResult([{ text: "late" }]);
    });

    const result = await runCronIsolatedAgentTurn({
      ...makeIsolatedAgentTurnParams({ job: makeIsolatedAgentTurnJob() }),
      abortSignal: abortController.signal,
    });

    expect(result.status).toBe("error");
    expect(snapshotEntry(cronSession.sessionEntry).status).toBe("timeout");
  });

  it("persists the terminal status: the last store write carries it, an earlier one running", async () => {
    const previousFastTestEnv = process.env.KAIJIBOT_TEST_FAST;
    delete process.env.KAIJIBOT_TEST_FAST;
    try {
      const cronSession = makeCronSession();
      resolveCronSessionMock.mockReturnValue(cronSession);
      const persisted: RunStatusSnapshot[] = [];
      updateSessionStoreMock.mockImplementation(
        async (_path: string, cb: (store: Record<string, unknown>) => void) => {
          const store: Record<string, unknown> = {};
          cb(store);
          const entry = Object.values(store)[0] as Record<string, unknown> | undefined;
          if (entry) {
            persisted.push(snapshotEntry(entry));
          }
        },
      );
      runWithModelFallbackMock.mockResolvedValueOnce(makeRunResult([{ text: "ok" }]));

      await runCronIsolatedAgentTurn(
        makeIsolatedAgentTurnParams({ job: makeIsolatedAgentTurnJob() }),
      );

      expect(persisted.some((row) => row.status === "running")).toBe(true);
      expect(persisted.at(-1)?.status).toBe("done");
      // Every write from the end on carries the end time, so a reader never sees done without it.
      expect(typeof persisted.at(-1)?.endedAt).toBe("number");
    } finally {
      restoreFastTestEnv(previousFastTestEnv);
    }
  });

  it("persists the failed status too when the run throws", async () => {
    const previousFastTestEnv = process.env.KAIJIBOT_TEST_FAST;
    delete process.env.KAIJIBOT_TEST_FAST;
    try {
      const cronSession = makeCronSession();
      resolveCronSessionMock.mockReturnValue(cronSession);
      const persisted: RunStatusSnapshot[] = [];
      updateSessionStoreMock.mockImplementation(
        async (_path: string, cb: (store: Record<string, unknown>) => void) => {
          const store: Record<string, unknown> = {};
          cb(store);
          const entry = Object.values(store)[0] as Record<string, unknown> | undefined;
          if (entry) {
            persisted.push(snapshotEntry(entry));
          }
        },
      );
      runWithModelFallbackMock.mockRejectedValueOnce(new Error("LLM provider timeout"));

      await runCronIsolatedAgentTurn(
        makeIsolatedAgentTurnParams({ job: makeIsolatedAgentTurnJob() }),
      );

      expect(persisted.at(-1)?.status).toBe("failed");
    } finally {
      restoreFastTestEnv(previousFastTestEnv);
    }
  });

  it("a failure to persist the terminal status never fails the job", async () => {
    const previousFastTestEnv = process.env.KAIJIBOT_TEST_FAST;
    delete process.env.KAIJIBOT_TEST_FAST;
    try {
      resolveCronSessionMock.mockReturnValue(makeCronSession());
      // Every earlier write succeeds; the one that would carry the terminal status fails.
      updateSessionStoreMock.mockImplementation(
        async (_path: string, cb: (store: Record<string, unknown>) => void) => {
          const store: Record<string, unknown> = {};
          cb(store);
          const entry = Object.values(store)[0] as RunStatusSnapshot | undefined;
          if (entry?.status === "done") {
            throw new Error("EACCES: store.json");
          }
        },
      );
      runWithModelFallbackMock.mockResolvedValueOnce(makeRunResult([{ text: "ok" }]));

      const result = await runCronIsolatedAgentTurn(
        makeIsolatedAgentTurnParams({ job: makeIsolatedAgentTurnJob() }),
      );

      expect(result.status).toBe("ok");
    } finally {
      restoreFastTestEnv(previousFastTestEnv);
    }
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "../logger.js";
import { waitForSessionAbortSettle } from "./attempt.session-abort-settle.js";

describe("waitForSessionAbortSettle", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("resolves only after the session's abort settle resolves", async () => {
    let settle!: () => void;
    const settlePromise = new Promise<void>((resolve) => {
      settle = resolve;
    });
    let settled = false;
    const waiting = waitForSessionAbortSettle({
      settlePromise,
      runId: "run-settle",
      sessionId: "sess-settle",
    }).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    settle();
    await waiting;
    expect(settled).toBe(true);
  });

  it("treats a failed abort settle as settled and warns", async () => {
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const settlePromise = Promise.reject(new Error("store write failed"));
    await expect(
      waitForSessionAbortSettle({
        settlePromise,
        runId: "run-fail",
        sessionId: "sess-fail",
      }),
    ).resolves.toBeUndefined();
    expect(
      warn.mock.calls.some((call) => String(call[0]).includes("session abort settle failed")),
    ).toBe(true);
  });

  it("stops waiting and warns when the session will not unwind", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
    const never = new Promise<void>(() => {});
    let settled = false;
    const waiting = waitForSessionAbortSettle({
      settlePromise: never,
      runId: "run-hang",
      sessionId: "sess-hang",
    }).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(2_000);
    await waiting;
    expect(settled).toBe(true);
    expect(
      warn.mock.calls.some((call) => String(call[0]).includes("session abort settle timed out")),
    ).toBe(true);
  });
});

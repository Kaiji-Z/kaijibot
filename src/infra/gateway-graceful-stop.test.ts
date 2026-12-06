import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasPendingGatewayGracefulStop,
  registerGatewayGracefulStopHandler,
  scheduleGatewayGracefulStop,
} from "./gateway-graceful-stop.js";

// Windows can only stop a process from outside with a hard kill, so restart and stop ask the
// gateway to drain, close its listener and exit itself. The request handler must answer before
// that starts, and a stop asked for in one run-loop lifecycle must never fire into the next.
describe("gateway graceful stop seam", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    registerGatewayGracefulStopHandler(null);
  });

  afterEach(() => {
    registerGatewayGracefulStopHandler(null);
    vi.useRealTimers();
  });

  it("refuses when no run loop registered a handler", () => {
    expect(scheduleGatewayGracefulStop({ delayMs: 0, reason: "update" })).toEqual({
      ok: false,
      reason: "unsupported",
    });
    expect(hasPendingGatewayGracefulStop()).toBe(false);
  });

  it("fires the handler only after the delay, so the response is written first", () => {
    const handler = vi.fn(() => true);
    registerGatewayGracefulStopHandler(handler);

    const scheduled = scheduleGatewayGracefulStop({ delayMs: 250, reason: "update" });

    expect(scheduled).toEqual({
      ok: true,
      pid: process.pid,
      delayMs: 250,
      reason: "update",
      coalesced: false,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(hasPendingGatewayGracefulStop()).toBe(true);

    vi.advanceTimersByTime(249);
    expect(handler).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(handler).toHaveBeenCalledExactlyOnceWith("update");
    expect(hasPendingGatewayGracefulStop()).toBe(false);
  });

  it("coalesces a second request while one is pending", () => {
    const handler = vi.fn(() => true);
    registerGatewayGracefulStopHandler(handler);

    const first = scheduleGatewayGracefulStop({ delayMs: 1000, reason: "update" });
    const second = scheduleGatewayGracefulStop({ delayMs: 0, reason: "gateway restart" });

    expect(first).toMatchObject({ ok: true, coalesced: false });
    expect(second).toMatchObject({ ok: true, coalesced: true });
    vi.runAllTimers();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith("update");
  });

  it("clamps the delay and defaults the reason", () => {
    const handler = vi.fn(() => true);
    registerGatewayGracefulStopHandler(handler);

    const scheduled = scheduleGatewayGracefulStop({ delayMs: 999_999, reason: "   " });

    expect(scheduled).toMatchObject({ ok: true, delayMs: 60_000, reason: "gateway.stop" });
    vi.runAllTimers();
    expect(handler).toHaveBeenCalledExactlyOnceWith("gateway.stop");

    expect(scheduleGatewayGracefulStop({ delayMs: -5 })).toMatchObject({ ok: true, delayMs: 0 });
    vi.runAllTimers();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("drops a pending stop when the run loop changes lifecycle", () => {
    const firstLifecycle = vi.fn(() => true);
    registerGatewayGracefulStopHandler(firstLifecycle);
    scheduleGatewayGracefulStop({ delayMs: 1000, reason: "update" });

    // An exit clears the handler; an in-process restart registers the next iteration's.
    const nextLifecycle = vi.fn(() => true);
    registerGatewayGracefulStopHandler(nextLifecycle);
    vi.runAllTimers();

    expect(firstLifecycle).not.toHaveBeenCalled();
    expect(nextLifecycle).not.toHaveBeenCalled();
    expect(hasPendingGatewayGracefulStop()).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import { createActivityBuffer, activityWants } from "./activityBuffer.ts";

const frame = (event: string, payload: Record<string, unknown>): GatewayFrame => ({
  type: "event",
  event,
  payload,
});

describe("activityWants", () => {
  it("keeps the lifecycle and tool boundaries, chat endings, row changes and approvals", () => {
    expect(activityWants(frame("agent", { stream: "lifecycle", data: { phase: "start" } }))).toBe(
      true,
    );
    expect(activityWants(frame("agent", { stream: "lifecycle", data: { phase: "end" } }))).toBe(
      true,
    );
    expect(activityWants(frame("agent", { stream: "lifecycle", data: { phase: "error" } }))).toBe(
      true,
    );
    expect(activityWants(frame("agent", { stream: "tool", data: { phase: "start" } }))).toBe(true);
    // The wire ends a tool call with phase "result" (recorded fixture 2026-12-20) — T5.1 fix.
    expect(activityWants(frame("agent", { stream: "tool", data: { phase: "result" } }))).toBe(true);
    expect(activityWants(frame("agent", { stream: "tool", data: { phase: "end" } }))).toBe(true);
    expect(activityWants(frame("agent", { stream: "tool", data: { phase: "delta" } }))).toBe(false);
    expect(activityWants(frame("agent", { stream: "tool", data: { phase: "update" } }))).toBe(
      false,
    );
    expect(activityWants(frame("chat", { state: "final" }))).toBe(true);
    expect(activityWants(frame("chat", { state: "error" }))).toBe(true);
    expect(activityWants(frame("chat", { state: "aborted" }))).toBe(true);
    expect(activityWants(frame("chat", { state: "delta" }))).toBe(false);
    expect(activityWants(frame("sessions.changed", { phase: "start" }))).toBe(true);
    expect(activityWants(frame("sessions.changed", { phase: "end" }))).toBe(true);
    expect(activityWants(frame("sessions.changed", { phase: "message" }))).toBe(false);
    expect(activityWants(frame("exec.approval.requested", {}))).toBe(true);
    expect(activityWants(frame("plugin.approval.resolved", {}))).toBe(true);
    expect(activityWants(frame("agent", { stream: "assistant", data: { delta: "…" } }))).toBe(
      false,
    );
    expect(activityWants(frame("session.message", {}))).toBe(false);
    expect(activityWants(frame("tick", {}))).toBe(false);
  });

  // R38, found live: the gateway sends a tool event only to the connection that started the run
  // and mirrors it to every session subscriber as `session.tool`. Without the mirror the wall
  // had no tool rows for runs started anywhere else.
  it("keeps a tool edge's session.tool mirror under the same phases as the agent frame", () => {
    for (const phase of ["start", "result", "end"]) {
      expect(
        activityWants(
          frame("session.tool", {
            stream: "tool",
            data: { phase },
            session: { key: "agent:main:main" },
          }),
        ),
        phase,
      ).toBe(true);
    }
    expect(activityWants(frame("session.tool", { stream: "tool", data: { phase: "delta" } }))).toBe(
      false,
    );
    expect(activityWants(frame("session.tool", { stream: "assistant", data: {} }))).toBe(false);
    expect(activityWants(frame("session.tool", {}))).toBe(false);
  });
});

describe("createActivityBuffer", () => {
  it("keeps only the edges, caps at the limit, newest last, and tells subscribers", () => {
    const buffer = createActivityBuffer(3);
    let notified = 0;
    buffer.subscribe(() => {
      notified += 1;
    });
    expect(buffer.push(frame("tick", {}))).toBe(false);
    for (let index = 0; index < 5; index += 1) {
      expect(
        buffer.push(frame("agent", { stream: "lifecycle", data: { phase: "start" }, n: index })),
      ).toBe(true);
    }
    expect(buffer.items()).toHaveLength(3);
    expect(buffer.version()).toBe(5);
    expect(notified).toBe(5);
    const items = buffer.items();
    expect((items[items.length - 1]?.frame.payload as { n: number }).n).toBe(4);
  });

  it("caps at 2000 rows and drops rows older than 24 hours (§5.8)", () => {
    const buffer = createActivityBuffer();
    const now = Date.now();
    const start = buffer.push(
      frame("agent", { stream: "lifecycle", data: { phase: "start" }, n: "old" }),
      now - 25 * 60 * 60 * 1000,
    );
    expect(start).toBe(true);
    for (let index = 0; index < 2000; index += 1) {
      buffer.push(
        frame("agent", { stream: "lifecycle", data: { phase: "start" }, n: index }),
        now - 1000,
      );
    }
    expect(buffer.items()).toHaveLength(2000);
    // The 25-hour-old entry is gone even though the row cap was not hit by it alone.
    expect((buffer.items()[0]?.frame.payload as { n: number }).n).toBe(0);
    // A fresh row pushes the oldest of the 2000 out (row cap bites).
    buffer.push(frame("agent", { stream: "lifecycle", data: { phase: "start" }, n: "new" }), now);
    const items = buffer.items();
    expect(items).toHaveLength(2000);
    expect((items[items.length - 1]?.frame.payload as { n: number }).n).toBe("new");
    expect((items[0]?.frame.payload as { n: number }).n).toBe(1);
  });

  it("anchors 「从 hh:mm 连接起」 on markConnected and notifies subscribers", () => {
    const createdAt = Date.now() - 5000;
    const buffer = createActivityBuffer();
    let notified = 0;
    buffer.subscribe(() => {
      notified += 1;
    });
    expect(buffer.connectAt()).toBeGreaterThanOrEqual(createdAt);
    buffer.markConnected(1_700_000_000_000);
    expect(buffer.connectAt()).toBe(1_700_000_000_000);
    expect(notified).toBe(1);
  });

  it("the history before the connection comes first and is cut at the wall's day as it is read", () => {
    const now = Date.now();
    const buffer = createActivityBuffer();
    expect(buffer.backfilled()).toBe(false);
    buffer.push(
      frame("agent", { stream: "lifecycle", data: { phase: "start" }, n: "live" }),
      now - 1000,
    );
    let notified = 0;
    buffer.subscribe(() => {
      notified += 1;
    });
    buffer.backfill([
      {
        receivedAt: now - 30 * 60 * 60 * 1000,
        frame: frame("agent", { stream: "lifecycle", data: { phase: "start" }, n: "too-old" }),
      },
      {
        receivedAt: now - 2 * 60 * 60 * 1000,
        frame: frame("agent", { stream: "lifecycle", data: { phase: "start" }, n: "history" }),
      },
    ]);
    expect(notified).toBe(1);
    expect(buffer.backfilled()).toBe(true);
    // What was handed over is counted as it was; what is read is cut at the day.
    expect(buffer.backfillCount()).toBe(2);
    expect(buffer.items().map((entry) => (entry.frame.payload as { n: string }).n)).toEqual([
      "history",
      "live",
    ]);
  });

  it("the first hello stays the first although the anchor moves on a reconnect", () => {
    const buffer = createActivityBuffer();
    const beforeHello = buffer.firstConnectAt();
    buffer.markConnected(1_700_000_000_000);
    buffer.markConnected(1_700_000_100_000);
    expect(buffer.connectAt()).toBe(1_700_000_100_000);
    expect(buffer.firstConnectAt()).toBe(1_700_000_000_000);
    expect(beforeHello).toBeLessThanOrEqual(Date.now());
  });
});

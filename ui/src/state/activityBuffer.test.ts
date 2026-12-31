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

  // D4 (.goal/SPEC-needs-you-activity.md §3): a read after a reconnect adds only what the buffer
  // lacks — the same edge read twice is once, and a tool edge the connection saw live is not
  // repeated by its copy from the transcript (that copy, with the turn's words, is the one kept).
  it("a later read adds only what the buffer lacks, by edge, and says what it covers until", () => {
    const T = Date.now() - 60_000;
    const buffer = createActivityBuffer();
    const edge = (event: string, payload: Record<string, unknown>, receivedAt: number) => ({
      receivedAt,
      frame: { type: "event", event, payload } as GatewayFrame,
    });
    // Live: the call c1 opened on run live1 (still open when the gateway went away).
    buffer.push(
      edge(
        "agent",
        {
          runId: "live1",
          stream: "tool",
          sessionKey: "s",
          data: { phase: "start", name: "read", toolCallId: "c1" },
        },
        T + 10,
      ).frame,
      T + 10,
    );
    const read = [
      edge("sessions.changed", { sessionKey: "s", phase: "start", runId: "hist:s:1", ts: T }, T),
      edge(
        "sessions.changed",
        { sessionKey: "s", phase: "start", runId: "live1", ts: T + 5, userText: "看下" },
        T + 5,
      ),
      // The live edge, read back with the words on it.
      edge(
        "agent",
        {
          runId: "live1",
          stream: "tool",
          sessionKey: "s",
          ts: T + 10,
          userText: "看下",
          data: { phase: "start", name: "read", toolCallId: "c1" },
        },
        T + 10,
      ),
      edge(
        "agent",
        {
          runId: "live1",
          stream: "tool",
          sessionKey: "s",
          ts: T + 20,
          data: { phase: "result", name: "read", toolCallId: "c1" },
        },
        T + 20,
      ),
    ];
    buffer.backfill(read);
    const names = buffer.items().map((entry) => {
      const payload = entry.frame.payload as { runId?: string; data?: { phase?: string } };
      return `${entry.frame.event}:${payload.runId ?? ""}:${payload.data?.phase ?? ""}`;
    });
    expect(names).toEqual([
      "sessions.changed:hist:s:1:",
      "sessions.changed:live1:",
      "agent:live1:start",
      "agent:live1:result",
    ]);
    // The kept copy of the start edge is the read one, with the words.
    const kept = buffer.items().find((entry) => entry.frame.event === "agent");
    expect((kept?.frame.payload as { userText?: string }).userText).toBe("看下");
    // Read again: nothing twice.
    buffer.backfill(read);
    expect(buffer.items()).toHaveLength(4);
    expect(buffer.backfillCount()).toBe(4);
    expect(buffer.coveredUntil()).toBe(T + 20);
    // A frame that arrives later moves the moment.
    buffer.push(
      edge(
        "agent",
        { runId: "live1", stream: "lifecycle", sessionKey: "s", data: { phase: "end" } },
        T + 30,
      ).frame,
      T + 30,
    );
    expect(buffer.coveredUntil()).toBe(T + 30);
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

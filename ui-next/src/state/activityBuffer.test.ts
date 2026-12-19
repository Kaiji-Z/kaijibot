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
    expect(activityWants(frame("agent", { stream: "tool", data: { phase: "end" } }))).toBe(true);
    expect(activityWants(frame("agent", { stream: "tool", data: { phase: "delta" } }))).toBe(false);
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
});

import { describe, expect, it, vi } from "vitest";
import { createEventBus } from "./event-bus.ts";

function frame(event: string, payload?: unknown) {
  return { type: "event" as const, event, payload };
}

describe("event bus", () => {
  it("calls handlers in registration order and passes payload and frame", () => {
    const bus = createEventBus();
    const order: string[] = [];
    bus.on("chat", (payload, received) => {
      order.push(`first:${String(payload)}:${received.event}`);
    });
    bus.on("chat", () => {
      order.push("second");
    });
    bus.emit(frame("chat", "a"));
    expect(order).toEqual(["first:a:chat", "second"]);
  });

  it("only reaches the handlers of that event", () => {
    const bus = createEventBus();
    const chat = vi.fn();
    const tick = vi.fn();
    bus.on("chat", chat);
    bus.on("tick", tick);
    bus.emit(frame("tick"));
    expect(chat).not.toHaveBeenCalled();
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("unsubscribe removes exactly one handler and is safe to call twice", () => {
    const bus = createEventBus();
    const first = vi.fn();
    const second = vi.fn();
    const off = bus.on("chat", first);
    bus.on("chat", second);
    off();
    off();
    bus.emit(frame("chat"));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(bus.handlerCount("chat")).toBe(1);
    expect(bus.handlerCount("never-registered")).toBe(0);
  });

  it("a throwing handler does not stop the later ones", () => {
    const bus = createEventBus();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const after = vi.fn();
    bus.on("chat", () => {
      throw new Error("store failed");
    });
    bus.on("chat", after);
    bus.emit(frame("chat"));
    expect(after).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("handlers subscribed during a delivery are not called for that frame", () => {
    const bus = createEventBus();
    const late = vi.fn();
    bus.on("chat", () => {
      bus.on("chat", late);
    });
    bus.emit(frame("chat"));
    expect(late).not.toHaveBeenCalled();
    bus.emit(frame("chat"));
    expect(late).toHaveBeenCalledTimes(1);
  });
});

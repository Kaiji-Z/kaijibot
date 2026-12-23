import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import {
  applyBootFrame,
  bootingFromHelloSnapshot,
  EMPTY_BOOT_STATE,
  type BootState,
} from "./bootStore.ts";

// The gateway says it is still starting through its health snapshot: hello's cached one, then
// the `health` events. A queued turn can then say why it is waiting (gateway follow-up #1).

describe("boot store", () => {
  const healthFrame = (payload: unknown): GatewayFrame =>
    ({ type: "event", event: "health", payload }) as GatewayFrame;

  it("takes the flag from a health event, either way", () => {
    const booting = applyBootFrame(EMPTY_BOOT_STATE, healthFrame({ booting: true }));
    expect(booting).toEqual({ booting: true });
    expect(applyBootFrame(booting, healthFrame({ booting: false }))).toEqual({ booting: false });
  });

  it("is left alone by other events and by a health event without the flag", () => {
    const state: BootState = { booting: true };
    expect(applyBootFrame(state, { type: "event", event: "tick", payload: { ts: 1 } })).toBe(state);
    expect(applyBootFrame(state, healthFrame({ ok: true }))).toBe(state);
    expect(applyBootFrame(state, healthFrame(null))).toBe(state);
    expect(applyBootFrame(state, healthFrame({ booting: "yes" }))).toBe(state);
  });

  it("reads hello's snapshot, which carries the cached health once the gateway has one", () => {
    expect(bootingFromHelloSnapshot({ health: { booting: true } })).toBe(true);
    expect(bootingFromHelloSnapshot({ health: { booting: false } })).toBe(false);
    expect(bootingFromHelloSnapshot({ health: {} })).toBeNull();
    expect(bootingFromHelloSnapshot(undefined)).toBeNull();
  });
});

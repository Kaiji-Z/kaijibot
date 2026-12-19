import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import {
  applyCoordinationEvent,
  applyCoordinationFrame,
  applyCoordinationSnapshot,
  EMPTY_COORDINATION_STATE,
} from "./coordinationStore.ts";

const changed = (payload: Record<string, unknown>): GatewayFrame => ({
  type: "event",
  event: "coordination.changed",
  payload,
});

describe("coordinationStore", () => {
  it("the snapshot loads rooms, handoffs and the coordinator", () => {
    const state = applyCoordinationSnapshot(EMPTY_COORDINATION_STATE, {
      rooms: [{ id: "r1", name: "Room" } as never],
      handoffs: [{ id: "h1" } as never],
      coordinatorAgentId: "main",
    });
    expect(state.rooms.map((room) => room.id)).toEqual(["r1"]);
    expect(state.handoffs.map((entry) => entry.id)).toEqual(["h1"]);
    expect(state.coordinatorAgentId).toBe("main");
    expect(state.loaded).toBe(true);
  });

  it("room and handoff changes upsert by id; the coordinator change replaces", () => {
    let state = applyCoordinationSnapshot(EMPTY_COORDINATION_STATE, {
      rooms: [{ id: "r1", name: "Old" } as never],
      coordinatorAgentId: null,
    });
    state = applyCoordinationEvent(state, {
      reason: "room",
      room: { id: "r1", name: "New" } as never,
    });
    expect(state.rooms[0]?.name).toBe("New");
    state = applyCoordinationEvent(state, {
      reason: "room",
      room: { id: "r2", name: "Second" } as never,
    });
    expect(state.rooms.map((room) => room.id)).toEqual(["r2", "r1"]);
    state = applyCoordinationEvent(state, { reason: "coordinator", coordinatorAgentId: "writer" });
    expect(state.coordinatorAgentId).toBe("writer");
  });

  it("applyCoordinationFrame only reacts to coordination.changed", () => {
    const state = applyCoordinationFrame(
      EMPTY_COORDINATION_STATE,
      changed({ reason: "coordinator", coordinatorAgentId: "m" }),
    );
    expect(state.coordinatorAgentId).toBe("m");
    expect(applyCoordinationFrame(state, { type: "event", event: "chat", payload: {} })).toBe(
      state,
    );
  });
});

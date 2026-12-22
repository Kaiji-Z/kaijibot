import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import {
  applyCoordinationEvent,
  applyCoordinationFrame,
  applyCoordinationSnapshot,
  EMPTY_COORDINATION_STATE,
} from "./coordinationStore.ts";

// The wire shape is pinned by the live gateway (R18): coordination.get answers
// {coordination: {version, orchestratorAgentId, rooms, handoffs}} and coordination.changed
// carries {kind, coordination: <the same snapshot>}. The UI reads the rooms only — handoffs
// and the 总管 pointer went with the handoff feature (2026-12-22), but the gateway still
// sends both, so the store must take the rooms out of a snapshot that carries them.

const changed = (payload: Record<string, unknown>): GatewayFrame => ({
  type: "event",
  event: "coordination.changed",
  payload,
});

const snapshot = (over: Record<string, unknown> = {}) => ({
  coordination: {
    version: 1,
    orchestratorAgentId: null,
    rooms: [],
    handoffs: [],
    ...over,
  },
});

describe("coordinationStore", () => {
  it("the snapshot loads the rooms and ignores the pointer and the handoffs", () => {
    const state = applyCoordinationSnapshot(
      EMPTY_COORDINATION_STATE,
      snapshot({
        orchestratorAgentId: "main",
        rooms: [{ id: "r1", name: "Room", memberAgentIds: ["main", "writer"] }],
        handoffs: [{ id: "h1", toAgentId: "writer", status: "queued" }],
      }),
    );
    expect(state.rooms.map((room) => room.id)).toEqual(["r1"]);
    expect(state).not.toHaveProperty("coordinatorAgentId");
    expect(state).not.toHaveProperty("handoffs");
    expect(state.loaded).toBe(true);
  });

  it("a payload without coordination just loads", () => {
    const bare = applyCoordinationSnapshot(EMPTY_COORDINATION_STATE, {});
    expect(bare.loaded).toBe(true);
    expect(bare.rooms).toEqual([]);
  });

  it("coordination.changed replaces the slice from its full snapshot", () => {
    let state = applyCoordinationSnapshot(
      EMPTY_COORDINATION_STATE,
      snapshot({ rooms: [{ id: "r1", name: "Old" }] }),
    );
    state = applyCoordinationEvent(state, {
      kind: "rooms",
      coordination: snapshot({
        rooms: [
          { id: "r1", name: "New" },
          { id: "r2", name: "Second" },
        ],
      }).coordination,
    });
    expect(state.rooms.map((room) => room.id)).toEqual(["r1", "r2"]);
    expect(state.rooms[0]?.name).toBe("New");
  });

  it("an event without a snapshot leaves the state alone", () => {
    const state = applyCoordinationSnapshot(
      EMPTY_COORDINATION_STATE,
      snapshot({ rooms: [{ id: "r1", name: "Room" }] }),
    );
    expect(applyCoordinationEvent(state, { kind: "rooms" })).toBe(state);
  });

  it("applyCoordinationFrame only reacts to coordination.changed", () => {
    const state = applyCoordinationFrame(
      EMPTY_COORDINATION_STATE,
      changed({
        kind: "rooms",
        coordination: snapshot({ rooms: [{ id: "r1", name: "Room" }] }).coordination,
      }),
    );
    expect(state.rooms.map((room) => room.id)).toEqual(["r1"]);
    expect(applyCoordinationFrame(state, { type: "event", event: "chat", payload: {} })).toBe(
      state,
    );
  });
});

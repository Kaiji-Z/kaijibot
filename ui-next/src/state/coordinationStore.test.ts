import { describe, expect, it } from "vitest";
import type { GatewayFrame } from "../gateway/frames.ts";
import {
  applyCoordinationEvent,
  applyCoordinationFrame,
  applyCoordinationSnapshot,
  EMPTY_COORDINATION_STATE,
} from "./coordinationStore.ts";

// The wire shapes are pinned by the live gateway (R18): coordination.get answers
// {coordination: {version, orchestratorAgentId, rooms, handoffs}} and coordination.changed
// carries {kind, coordination: <the same snapshot>}.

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
  it("the snapshot loads rooms, handoffs and maps the orchestrator to the coordinator", () => {
    const state = applyCoordinationSnapshot(
      EMPTY_COORDINATION_STATE,
      snapshot({
        orchestratorAgentId: "main",
        rooms: [{ id: "r1", name: "Room", memberAgentIds: ["main", "writer"] }],
        handoffs: [{ id: "h1", toAgentId: "writer", status: "queued" }],
      }),
    );
    expect(state.rooms.map((room) => room.id)).toEqual(["r1"]);
    expect(state.handoffs.map((entry) => entry.id)).toEqual(["h1"]);
    expect(state.coordinatorAgentId).toBe("main");
    expect(state.loaded).toBe(true);
  });

  it("a null orchestrator stays null and a payload without coordination just loads", () => {
    const empty = applyCoordinationSnapshot(EMPTY_COORDINATION_STATE, snapshot());
    expect(empty.coordinatorAgentId).toBeNull();
    expect(empty.loaded).toBe(true);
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
    state = applyCoordinationEvent(state, {
      kind: "orchestrator",
      coordination: snapshot({ orchestratorAgentId: "writer" }).coordination,
    });
    expect(state.coordinatorAgentId).toBe("writer");
  });

  it("an event without a snapshot leaves the state alone", () => {
    const state = applyCoordinationSnapshot(
      EMPTY_COORDINATION_STATE,
      snapshot({ orchestratorAgentId: "main" }),
    );
    expect(applyCoordinationEvent(state, { kind: "handoff" })).toBe(state);
  });

  it("applyCoordinationFrame only reacts to coordination.changed", () => {
    const state = applyCoordinationFrame(
      EMPTY_COORDINATION_STATE,
      changed({
        kind: "orchestrator",
        coordination: snapshot({ orchestratorAgentId: "m" }).coordination,
      }),
    );
    expect(state.coordinatorAgentId).toBe("m");
    expect(applyCoordinationFrame(state, { type: "event", event: "chat", payload: {} })).toBe(
      state,
    );
  });
});

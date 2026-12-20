import type { HandoffRecord, Room } from "../domain/types.ts";
import { asObject, type GatewayFrame } from "../gateway/frames.ts";

// The coordination view (rooms, handoffs, the coordinator; spec §7/§8.3). The wire shapes are
// PINNED by the live gateway (R18): `coordination.get` answers `{coordination: {version,
// orchestratorAgentId, rooms, handoffs}}` and `coordination.changed` carries
// `{kind: "rooms"|"handoff"|"orchestrator", coordination: <full snapshot>}`. The store maps
// the gateway's `orchestratorAgentId` to the UI's coordinatorAgentId (总管).

export type CoordinationState = {
  rooms: Room[];
  handoffs: HandoffRecord[];
  coordinatorAgentId: string | null;
  loaded: boolean;
};

export const EMPTY_COORDINATION_STATE: CoordinationState = {
  rooms: [],
  handoffs: [],
  coordinatorAgentId: null,
  loaded: false,
};

export type CoordinationGetPayload = {
  coordination?: {
    version?: unknown;
    orchestratorAgentId?: unknown;
    rooms?: unknown;
    handoffs?: unknown;
  };
};

export type CoordinationSnapshot = {
  rooms: Room[];
  handoffs: HandoffRecord[];
  coordinatorAgentId: string | null;
};

function roomsOf(value: unknown): Room[] {
  return Array.isArray(value) ? (value.filter(asObject) as Room[]) : [];
}

function handoffsOf(value: unknown): HandoffRecord[] {
  return Array.isArray(value) ? (value.filter(asObject) as HandoffRecord[]) : [];
}

/** `coordination.get` / the `coordination.changed` snapshot → the store's view. */
export function applyCoordinationSnapshot(
  state: CoordinationState,
  payload: CoordinationGetPayload,
): CoordinationState {
  const data = asObject(payload.coordination);
  if (!data) {
    return { ...state, loaded: true };
  }
  return {
    rooms: roomsOf(data.rooms),
    handoffs: handoffsOf(data.handoffs),
    coordinatorAgentId:
      typeof data.orchestratorAgentId === "string" ? data.orchestratorAgentId : null,
    loaded: true,
  };
}

export type CoordinationChangedPayload = {
  kind?: "rooms" | "handoff" | "orchestrator" | string;
  coordination?: CoordinationGetPayload["coordination"];
};

export function applyCoordinationEvent(
  state: CoordinationState,
  payload: CoordinationChangedPayload,
): CoordinationState {
  if (!payload.coordination) {
    return state;
  }
  // The event carries the full snapshot — replace wholesale.
  return applyCoordinationSnapshot(state, { coordination: payload.coordination });
}

export function applyCoordinationFrame(
  state: CoordinationState,
  frame: GatewayFrame,
): CoordinationState {
  if (frame.event !== "coordination.changed") {
    return state;
  }
  const payload = asObject(frame.payload) as CoordinationChangedPayload | null;
  return payload ? applyCoordinationEvent(state, payload) : state;
}

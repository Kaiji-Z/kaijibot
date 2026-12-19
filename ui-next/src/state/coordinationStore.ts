import type { HandoffRecord, Room } from "../domain/types.ts";
import { asObject, type GatewayFrame } from "../gateway/frames.ts";

// The coordination view (rooms, handoffs, the coordinator; spec 7). The gateway methods
// (`coordination.get` / `coordination.changed`) are built in T4; this store keeps the shapes of
// spec 8.3 and merges by id, so the pages of T4 read a ready state. Like attention: the exact
// payload of `coordination.changed` is pinned in T4.1 and only this pure function has to move.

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
  rooms?: Room[];
  handoffs?: HandoffRecord[];
  coordinatorAgentId?: string | null;
};

export function applyCoordinationSnapshot(
  state: CoordinationState,
  payload: CoordinationGetPayload,
): CoordinationState {
  return {
    rooms: Array.isArray(payload.rooms) ? payload.rooms : state.rooms,
    handoffs: Array.isArray(payload.handoffs) ? payload.handoffs : state.handoffs,
    coordinatorAgentId: payload.coordinatorAgentId ?? null,
    loaded: true,
  };
}

export type CoordinationChangedPayload = {
  reason?: "room" | "handoff" | "coordinator" | string;
  room?: Room;
  handoff?: HandoffRecord;
  coordinatorAgentId?: string | null;
};

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const index = list.findIndex((existing) => existing.id === item.id);
  if (index < 0) {
    return [item, ...list];
  }
  const next = [...list];
  next[index] = item;
  return next;
}

export function applyCoordinationEvent(
  state: CoordinationState,
  payload: CoordinationChangedPayload,
): CoordinationState {
  switch (payload.reason) {
    case "room":
      return payload.room ? { ...state, rooms: upsertById(state.rooms, payload.room) } : state;
    case "handoff":
      return payload.handoff
        ? { ...state, handoffs: upsertById(state.handoffs, payload.handoff) }
        : state;
    case "coordinator":
      return { ...state, coordinatorAgentId: payload.coordinatorAgentId ?? null };
    default:
      return state;
  }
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

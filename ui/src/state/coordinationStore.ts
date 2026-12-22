import type { Room } from "../domain/types.ts";
import { asObject, type GatewayFrame } from "../gateway/frames.ts";

// The coordination view (the rooms; spec §7/§8.3). The wire shape is PINNED by the live gateway
// (R18): `coordination.get` answers `{coordination: {version, orchestratorAgentId, rooms,
// handoffs}}` and `coordination.changed` carries `{kind, coordination: <full snapshot>}`. The
// UI reads the rooms only: handoffs were retired on 2026-12-22 and the 总管 pointer
// (`orchestratorAgentId`) existed to receive them, so both stay unread here.

export type CoordinationState = {
  rooms: Room[];
  loaded: boolean;
};

export const EMPTY_COORDINATION_STATE: CoordinationState = {
  rooms: [],
  loaded: false,
};

export type CoordinationGetPayload = {
  coordination?: {
    version?: unknown;
    rooms?: unknown;
  };
};

function roomsOf(value: unknown): Room[] {
  return Array.isArray(value) ? (value.filter(asObject) as Room[]) : [];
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
    loaded: true,
  };
}

export type CoordinationChangedPayload = {
  kind?: string;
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

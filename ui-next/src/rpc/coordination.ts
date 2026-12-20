import type { HandoffRecord, Room } from "../domain/types.ts";
import type { CoordinationSnapshot } from "../state/coordinationStore.ts";
import type { GatewayRequest } from "./attention.ts";

// The coordination RPCs (spec §8.3/§8.4): the snapshot pull for the pages and the
// bots.handoff send. `coordination.changed` updates the store through the frame path.

export async function fetchCoordination(request: GatewayRequest): Promise<CoordinationSnapshot> {
  const payload = (await request("coordination.get", {})) as {
    coordination?: { rooms?: unknown; handoffs?: unknown; orchestratorAgentId?: unknown };
  };
  const data = payload.coordination ?? {};
  return {
    rooms: Array.isArray(data.rooms) ? (data.rooms as CoordinationSnapshot["rooms"]) : [],
    handoffs: Array.isArray(data.handoffs)
      ? (data.handoffs as CoordinationSnapshot["handoffs"])
      : [],
    coordinatorAgentId:
      typeof data.orchestratorAgentId === "string" ? data.orchestratorAgentId : null,
  };
}

export async function sendHandoff(
  request: GatewayRequest,
  params: {
    toAgentId: string;
    message: string;
    fromAgentId?: string;
    quote?: string;
    coordinator?: boolean;
  },
): Promise<HandoffRecord> {
  const payload = (await request("bots.handoff", params)) as { handoff?: HandoffRecord };
  if (!payload.handoff) {
    throw new Error("bots.handoff returned no handoff record");
  }
  return payload.handoff;
}

// ----- rooms.* (spec §8.3, shapes pinned by the live gateway R18) -----

export async function createRoom(
  request: GatewayRequest,
  params: { name: string; memberAgentIds: string[]; defaultAgentId?: string },
): Promise<Room> {
  const payload = (await request("rooms.create", params)) as { room?: Room };
  if (!payload.room) {
    throw new Error("rooms.create returned no room");
  }
  return payload.room;
}

export function patchRoom(
  request: GatewayRequest,
  params: {
    roomId: string;
    name?: string;
    defaultAgentId?: string;
    addAgentIds?: string[];
    removeAgentIds?: string[];
  },
): Promise<{ room: Room }> {
  return request("rooms.patch", params) as Promise<{ room: Room }>;
}

export function deleteRoom(
  request: GatewayRequest,
  params: { roomId: string; deleteSessions?: boolean },
): Promise<unknown> {
  return request("rooms.delete", params);
}

/** One member's send outcome of `rooms.send`. */
export type RoomSendResult = {
  agentId: string;
  sessionKey: string;
  runId?: string;
  status: string;
};

export async function sendRoomMessage(
  request: GatewayRequest,
  params: { roomId: string; message: string; toAgentIds: string[] },
): Promise<RoomSendResult[]> {
  const payload = (await request("rooms.send", params)) as { results?: RoomSendResult[] };
  return Array.isArray(payload.results) ? payload.results : [];
}

/** `coordination.setOrchestrator` — `null` clears the pointer (the default bot resumes). */
export function setOrchestrator(request: GatewayRequest, agentId: string | null): Promise<unknown> {
  return request("coordination.setOrchestrator", { agentId });
}

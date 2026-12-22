import type { Room } from "../domain/types.ts";
import type { GatewayRequest } from "./attention.ts";

// The room RPCs (spec §8.3/§8.4). The snapshot pull lives inline in state/initial-sync.ts (the
// app's single call site — the standalone fetchCoordination wrapper used to sit here dead;
// review finding). `bots.handoff` has no wrapper: handoffs were retired from the UI on
// 2026-12-22 — bots work together through rooms and spawned subtasks only.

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

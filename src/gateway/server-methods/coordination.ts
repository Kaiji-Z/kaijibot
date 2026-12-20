import { isCoordinationStoreError } from "../coordination-store.js";
import {
  ErrorCodes,
  errorShape,
  validateCoordinationGetParams,
  validateCoordinationSetOrchestratorParams,
  validateRoomsCreateParams,
  validateRoomsDeleteParams,
  validateRoomsPatchParams,
  validateRoomsSendParams,
} from "../protocol/index.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";
import { assertValidParams } from "./validation.js";

// Coordination + rooms methods (spec §8.3 / §8.6 item 5). The store lives on the gateway
// request context (required, like questionManager); handlers are thin validation over it and
// map typed store errors to INVALID_REQUEST with the store's code in the message.

function respondStoreError(respond: RespondFn, error: unknown): void {
  if (isCoordinationStoreError(error)) {
    respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, error.message));
    return;
  }
  respond(
    false,
    undefined,
    errorShape(
      ErrorCodes.UNAVAILABLE,
      `coordination operation failed: ${String(error).slice(0, 200)}`,
    ),
  );
}

export const coordinationHandlers: GatewayRequestHandlers = {
  "coordination.get": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateCoordinationGetParams, "coordination.get", respond)) {
      return;
    }
    try {
      respond(true, { coordination: await context.coordinationStore.get() }, undefined);
    } catch (error) {
      respondStoreError(respond, error);
    }
  },

  "coordination.setOrchestrator": async ({ params, respond, context }) => {
    if (
      !assertValidParams(
        params,
        validateCoordinationSetOrchestratorParams,
        "coordination.setOrchestrator",
        respond,
      )
    ) {
      return;
    }
    const p = params as { agentId: string | null };
    try {
      const coordination = await context.coordinationStore.setOrchestrator(p.agentId);
      respond(true, { coordination }, undefined);
    } catch (error) {
      respondStoreError(respond, error);
    }
  },

  "rooms.create": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateRoomsCreateParams, "rooms.create", respond)) {
      return;
    }
    const p = params as {
      name: string;
      memberAgentIds: string[];
      defaultAgentId?: string;
      locale?: "en" | "zh-CN";
    };
    try {
      const room = await context.coordinationStore.createRoom({
        name: p.name,
        memberAgentIds: p.memberAgentIds,
        ...(p.defaultAgentId !== undefined ? { defaultAgentId: p.defaultAgentId } : {}),
        ...(p.locale !== undefined ? { locale: p.locale } : {}),
      });
      respond(true, { room }, undefined);
    } catch (error) {
      respondStoreError(respond, error);
    }
  },

  "rooms.patch": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateRoomsPatchParams, "rooms.patch", respond)) {
      return;
    }
    const p = params as {
      roomId: string;
      name?: string;
      defaultAgentId?: string;
      addAgentIds?: string[];
      removeAgentIds?: string[];
    };
    try {
      const room = await context.coordinationStore.patchRoom({
        roomId: p.roomId,
        ...(p.name !== undefined ? { name: p.name } : {}),
        ...(p.defaultAgentId !== undefined ? { defaultAgentId: p.defaultAgentId } : {}),
        ...(p.addAgentIds !== undefined ? { addAgentIds: p.addAgentIds } : {}),
        ...(p.removeAgentIds !== undefined ? { removeAgentIds: p.removeAgentIds } : {}),
      });
      respond(true, { room }, undefined);
    } catch (error) {
      respondStoreError(respond, error);
    }
  },

  "rooms.delete": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateRoomsDeleteParams, "rooms.delete", respond)) {
      return;
    }
    const p = params as { roomId: string; deleteSessions?: boolean };
    try {
      await context.coordinationStore.deleteRoom(p.roomId, p.deleteSessions ?? false);
      respond(true, { ok: true }, undefined);
    } catch (error) {
      respondStoreError(respond, error);
    }
  },

  "rooms.send": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateRoomsSendParams, "rooms.send", respond)) {
      return;
    }
    const p = params as { roomId: string; message: string; toAgentIds?: string[] };
    try {
      const results = await context.coordinationStore.sendToRoom(p.roomId, p.message, p.toAgentIds);
      respond(true, { results }, undefined);
    } catch (error) {
      respondStoreError(respond, error);
    }
  },
};

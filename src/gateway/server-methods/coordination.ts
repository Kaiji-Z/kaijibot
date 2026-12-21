import { listAgentEntries } from "../../agents/agent-scope.js";
import { isEmbeddedPiRunActive } from "../../agents/pi-embedded-runner/runs.js";
import { loadConfig } from "../../config/config.js";
import { isCoordinationStoreError } from "../coordination-store.js";
import { formatHandoffOriginNote } from "../coordination-text.js";
import {
  ErrorCodes,
  errorShape,
  validateBotsHandoffParams,
  validateCoordinationGetParams,
  validateCoordinationSetOrchestratorParams,
  validateRoomsCreateParams,
  validateRoomsDeleteParams,
  validateRoomsPatchParams,
  validateRoomsSendParams,
} from "../protocol/index.js";
import { loadSessionEntry } from "../session-utils.js";
import { appendAndBroadcastAssistantNote } from "./chat.js";
import type { GatewayRequestHandlers, GatewayRequestContext, RespondFn } from "./types.js";
import { assertValidParams } from "./validation.js";

// Coordination + rooms methods (spec §8.3 / §8.6 item 5) and bots.handoff (§8.4). The store
// lives on the gateway request context (required, like questionManager); handlers are thin
// validation over it and map typed store errors to INVALID_REQUEST with the store's code.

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

/** §8.4 step 5's gate: the origin note is only left when the source bot's main session has
 * no run in flight (tracked RPC runs + embedded runs, same as sessions.send's interrupt). */
function isSessionRunActive(context: GatewayRequestContext, sessionKey: string): boolean {
  for (const active of context.chatAbortControllers.values()) {
    if (active.sessionKey === sessionKey) {
      return true;
    }
  }
  const { entry } = loadSessionEntry(sessionKey);
  const sessionId = entry?.sessionId;
  return typeof sessionId === "string" && sessionId ? isEmbeddedPiRunActive(sessionId) : false;
}

async function leaveHandoffOriginNote(
  context: GatewayRequestContext,
  fromAgentId: string,
  toAgentId: string,
  message: string,
): Promise<void> {
  const toName =
    listAgentEntries(loadConfig()).find((entry) => entry.id === toAgentId)?.name ?? toAgentId;
  await appendAndBroadcastAssistantNote({
    sessionKey: `agent:${fromAgentId}:main`,
    message: formatHandoffOriginNote({ toName, message }),
    label: "handoff",
    context,
  });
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

  "bots.handoff": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateBotsHandoffParams, "bots.handoff", respond)) {
      return;
    }
    const p = params as {
      toAgentId: string;
      message: string;
      fromAgentId?: string;
      quote?: string;
      locale?: "en" | "zh-CN";
      coordinator?: boolean;
    };
    try {
      const record = await context.coordinationStore.handoff({
        toAgentId: p.toAgentId,
        message: p.message,
        ...(p.fromAgentId !== undefined ? { fromAgentId: p.fromAgentId } : {}),
        ...(p.quote !== undefined ? { quote: p.quote } : {}),
        ...(p.locale !== undefined ? { locale: p.locale } : {}),
        ...(p.coordinator === true ? { coordinator: true } : {}),
      });
      // The origin note (§8.4 step 5): only when the source bot's main session is idle;
      // failures are non-fatal — the handoff itself already happened. A handoff the sessions
      // path refused did not happen, so A's transcript gets no "已转交给" line for it.
      if (p.fromAgentId && record.status !== "failed") {
        const fromKey = `agent:${p.fromAgentId}:main`;
        let active = false;
        try {
          active = isSessionRunActive(context, fromKey);
        } catch {
          active = false;
        }
        if (!active) {
          try {
            await leaveHandoffOriginNote(context, p.fromAgentId, p.toAgentId, p.message);
          } catch {
            /* best effort */
          }
        }
      }
      respond(true, { handoff: record }, undefined);
    } catch (error) {
      respondStoreError(respond, error);
    }
  },
};

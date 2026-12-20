import type { AttentionRegistry } from "../attention-registry.js";
import {
  ErrorCodes,
  errorShape,
  validateAttentionAckParams,
  validateAttentionListParams,
} from "../protocol/index.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";
import { assertValidParams } from "./validation.js";

// "Needs you" registry methods (spec §8.6 item 5). The registry lives on the gateway request
// context, like the approval managers; handlers below are thin validations over it.

function respondNoRegistry(respond: RespondFn): void {
  respond(
    false,
    undefined,
    errorShape(ErrorCodes.UNAVAILABLE, "attention registry is not available"),
  );
}

export const attentionHandlers: GatewayRequestHandlers = {
  "attention.list": async ({ params, respond, context }) => {
    const registry = context.attentionRegistry;
    if (!registry) {
      respondNoRegistry(respond);
      return;
    }
    if (!assertValidParams(params, validateAttentionListParams, "attention.list", respond)) {
      return;
    }
    const p = params as { status?: "open" | "all"; limit?: number };
    // Liveness first: approval/pairing items whose source is gone flip to resolved before
    // the listing is built (spec §8.2 list rule).
    await registry.refreshLiveness();
    respond(true, { items: registry.list(p.status, p.limit) }, undefined);
  },
  "attention.ack": async ({ params, respond, context }) => {
    const registry = context.attentionRegistry;
    if (!registry) {
      respondNoRegistry(respond);
      return;
    }
    if (!assertValidParams(params, validateAttentionAckParams, "attention.ack", respond)) {
      return;
    }
    const p = params as { id: string };
    const result: ReturnType<AttentionRegistry["ack"]> = registry.ack(p.id);
    if (!result.ok) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, result.error));
      return;
    }
    respond(true, { ok: true, item: result.item }, undefined);
  },
};

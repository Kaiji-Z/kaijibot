import type { HandoffRecord } from "../domain/types.ts";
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

import { scheduleGatewayGracefulStop } from "../../infra/gateway-graceful-stop.js";
import { normalizeOptionalString } from "../../shared/string-coerce.js";
import { formatControlPlaneActor, resolveControlPlaneActor } from "../control-plane-audit.js";
import { ErrorCodes, errorShape, validateGatewayStopParams } from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";
import { assertValidParams } from "./validation.js";

// Windows can only stop a process from outside with a hard kill, so `kaijibot gateway
// stop|restart` and `kaijibot update` ask the gateway to drain, close its listener and exit
// itself. The answer is on the wire before the delay runs out.
export const gatewayLifecycleHandlers: GatewayRequestHandlers = {
  "gateway.stop": ({ params, respond, client, context }) => {
    if (!assertValidParams(params, validateGatewayStopParams, "gateway.stop", respond)) {
      return;
    }
    const actor = resolveControlPlaneActor(client);
    const note = normalizeOptionalString(params.note)?.slice(0, 200);
    const reason = note ?? "gateway.stop";
    const scheduled = scheduleGatewayGracefulStop({ delayMs: params.delayMs, reason });
    if (!scheduled.ok) {
      context?.logGateway?.warn(
        `gateway.stop refused reason=${reason} detail=${scheduled.reason} ${formatControlPlaneActor(actor)}`,
      );
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.UNAVAILABLE,
          "this gateway cannot stop itself on request (no run loop); stop it from outside",
          { details: { method: "gateway.stop" } },
        ),
      );
      return;
    }
    context?.logGateway?.info(
      `gateway.stop ${scheduled.coalesced ? "coalesced" : "scheduled"} ${formatControlPlaneActor(actor)} delayMs=${scheduled.delayMs} reason=${scheduled.reason}`,
    );
    respond(true, { ok: true, scheduled }, undefined);
  },
};

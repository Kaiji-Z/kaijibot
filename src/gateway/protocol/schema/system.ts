import { Type } from "typebox";

// `health` answers from the cache unless asked to probe. The snapshot it returns carries
// `booting`: true while the gateway's startup sequence is still running.

export const HealthParamsSchema = Type.Object(
  { probe: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
);

export const GatewayIdentityGetParamsSchema = Type.Object({}, { additionalProperties: false });

export const LastHeartbeatParamsSchema = Type.Object({}, { additionalProperties: false });

export const SetHeartbeatsParamsSchema = Type.Object(
  { enabled: Type.Boolean() },
  { additionalProperties: false },
);

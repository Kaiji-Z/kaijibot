import { Type } from "typebox";

// Both act on the default agent's workspace, chosen by the gateway: neither takes a parameter.

export const DoctorMemoryStatusParamsSchema = Type.Object({}, { additionalProperties: false });

export const DoctorMemoryResetGroundedShortTermParamsSchema = Type.Object(
  {},
  { additionalProperties: false },
);

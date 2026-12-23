import { Type } from "typebox";

// Wake words. The handler trims them, drops the blanks, keeps 32 at most and falls back to the
// defaults when nothing is left.

export const VoicewakeGetParamsSchema = Type.Object({}, { additionalProperties: false });

export const VoicewakeSetParamsSchema = Type.Object(
  { triggers: Type.Array(Type.String()) },
  { additionalProperties: false },
);

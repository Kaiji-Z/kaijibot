import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// Dialogues are the `memory/dialogues/<date>-<time>.md` files of an agent workspace. The file
// name is checked against that pattern by the handler, which answers with the reason.

export const DialoguesListParamsSchema = Type.Object(
  { agentId: Type.Optional(NonEmptyString) },
  { additionalProperties: false },
);

export const DialoguesGetParamsSchema = Type.Object(
  { agentId: NonEmptyString, filename: NonEmptyString },
  { additionalProperties: false },
);

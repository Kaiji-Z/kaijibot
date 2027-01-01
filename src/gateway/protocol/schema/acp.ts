import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// The Control UI's model picker on a conversation that runs on a vendor's agent (C2,
// .goal/SPEC-antigravity-quota.md): the vendor named, the account's models as the session's
// agent states them and the one the session runs, and a switch of the live session to one of
// them — what `/acp model` lists and does, over the gateway.

export const AcpSessionModelsParamsSchema = Type.Object(
  { sessionKey: NonEmptyString },
  { additionalProperties: false },
);

export type AcpSessionModelsParams = { sessionKey: string };

export const AcpSessionModelSchema = Type.Object(
  { id: NonEmptyString, name: Type.Optional(Type.String()) },
  { additionalProperties: false },
);

export type AcpSessionModel = { id: string; name?: string };

export const AcpSessionModelsResultSchema = Type.Object(
  {
    /** How the conversation comes to the vendor: switched to it, or its bot configured for it; null when it does not run on one. */
    conversation: Type.Union([Type.Literal("switched"), Type.Literal("configured"), Type.Null()]),
    backend: Type.Optional(Type.String()),
    current: Type.Optional(Type.Union([NonEmptyString, Type.Null()])),
    models: Type.Optional(Type.Array(AcpSessionModelSchema)),
    /** Why no models are listed when none are: the session is not there yet, or cannot be read. */
    reason: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export type AcpSessionModelsResult = {
  conversation: "switched" | "configured" | null;
  backend?: string;
  current?: string | null;
  models?: AcpSessionModel[];
  reason?: string;
};

export const AcpSessionModelParamsSchema = Type.Object(
  { sessionKey: NonEmptyString, model: NonEmptyString },
  { additionalProperties: false },
);

export type AcpSessionModelParams = { sessionKey: string; model: string };

export const AcpSessionModelResultSchema = Type.Object(
  { ok: Type.Literal(true), backend: Type.Optional(Type.String()), model: NonEmptyString },
  { additionalProperties: false },
);

export type AcpSessionModelResult = { ok: true; backend?: string; model: string };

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
    /**
     * How the conversation comes to the vendor: switched to it; null when it does not run on one.
     * `configured` is kept for clients of v2027.1.2, the one release whose gateways answered it
     * (a bot's own conversation, by its configuration, until the operator ended that on
     * 2027-01-02); no gateway answers it since.
     */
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

// The picker's agent row (.goal/SPEC-model-picker-vendor.md): one agent per registered backend,
// and a backend's models for a conversation that does not run on it yet — read without moving
// the conversation (a probe session lists them and is closed again). `ok: false` is an answer
// the picker shows — the reason, and the vendor's own diagnosis when its session could not
// start — not a failed request.

export const AcpBackendsParamsSchema = Type.Object({}, { additionalProperties: false });

export type AcpBackendsParams = Record<string, never>;

export const AcpBackendInfoSchema = Type.Object(
  { id: NonEmptyString, healthy: Type.Boolean() },
  { additionalProperties: false },
);

export type AcpBackendInfo = { id: string; healthy: boolean };

export const AcpBackendsResultSchema = Type.Object(
  { backends: Type.Array(AcpBackendInfoSchema) },
  { additionalProperties: false },
);

export type AcpBackendsResult = { backends: AcpBackendInfo[] };

export const AcpBackendModelsParamsSchema = Type.Object(
  { sessionKey: NonEmptyString, backend: NonEmptyString },
  { additionalProperties: false },
);

export type AcpBackendModelsParams = { sessionKey: string; backend: string };

export const AcpBackendDoctorSchema = Type.Object(
  {
    ok: Type.Boolean(),
    code: Type.Optional(Type.String()),
    message: Type.String(),
    installCommand: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export type AcpBackendDoctor = {
  ok: boolean;
  code?: string;
  message: string;
  installCommand?: string;
};

export const AcpBackendModelsResultSchema = Type.Object(
  {
    ok: Type.Boolean(),
    backend: Type.String(),
    /** The account's models; empty when `ok` is false. */
    models: Type.Array(AcpSessionModelSchema),
    /** The model the conversation's own session runs on the vendor; null when it runs on none. */
    current: Type.Optional(Type.Union([NonEmptyString, Type.Null()])),
    /** Where the list was read: the conversation's live session, a fresh reading, or the cache. */
    source: Type.Optional(
      Type.Union([Type.Literal("session"), Type.Literal("cache"), Type.Literal("probe")]),
    ),
    /** Why no models are listed when none are. */
    reason: Type.Optional(Type.String()),
    message: Type.Optional(Type.String()),
    doctor: Type.Optional(AcpBackendDoctorSchema),
  },
  { additionalProperties: false },
);

export type AcpBackendModelsResult = {
  ok: boolean;
  backend: string;
  models: AcpSessionModel[];
  current?: string | null;
  source?: "session" | "cache" | "probe";
  reason?: string;
  message?: string;
  doctor?: AcpBackendDoctor;
};

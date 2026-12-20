import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// Coordination store + rooms (spec §8.3): a small persisted JSON store with the orchestrator
// pointer, rooms (member bots each with their own room session) and handoff records. All
// methods are additive; `coordination.changed` carries the full snapshot (≤50 rooms).

export const COORDINATION_LOCALES = ["en", "zh-CN"] as const;

export type CoordinationLocale = (typeof COORDINATION_LOCALES)[number];

export const HANDOFF_STATUSES = ["queued", "running", "done", "failed", "aborted"] as const;

export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

export const CoordinationLocaleSchema = Type.String({ enum: [...COORDINATION_LOCALES] });

export const RoomSchema = Type.Object(
  {
    id: NonEmptyString,
    name: NonEmptyString,
    memberAgentIds: Type.Array(Type.String(), { minItems: 2, maxItems: 12 }),
    defaultAgentId: NonEmptyString,
    /** One session per member, created through the sessions.create path. */
    sessionKeys: Type.Record(Type.String(), NonEmptyString),
    createdAtMs: Type.Integer({ minimum: 0 }),
    updatedAtMs: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

export type Room = {
  id: string;
  name: string;
  memberAgentIds: string[];
  defaultAgentId: string;
  sessionKeys: Record<string, string>;
  createdAtMs: number;
  updatedAtMs: number;
};

export const HandoffRecordSchema = Type.Object(
  {
    id: NonEmptyString,
    fromAgentId: Type.Optional(NonEmptyString),
    toAgentId: NonEmptyString,
    message: NonEmptyString,
    quote: Type.Optional(Type.String({ maxLength: 4000 })),
    locale: Type.Optional(CoordinationLocaleSchema),
    status: Type.String({ enum: [...HANDOFF_STATUSES] }),
    runId: Type.Optional(NonEmptyString),
    sessionKey: Type.Optional(NonEmptyString),
    createdAtMs: Type.Integer({ minimum: 0 }),
    startedAtMs: Type.Optional(Type.Integer({ minimum: 0 })),
    endedAtMs: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false },
);

export type HandoffRecord = {
  id: string;
  fromAgentId?: string;
  toAgentId: string;
  message: string;
  quote?: string;
  locale?: CoordinationLocale;
  status: HandoffStatus;
  runId?: string;
  sessionKey?: string;
  createdAtMs: number;
  startedAtMs?: number;
  endedAtMs?: number;
};

export const CoordinationDataSchema = Type.Object(
  {
    version: Type.Literal(1),
    orchestratorAgentId: Type.Union([NonEmptyString, Type.Null()]),
    rooms: Type.Array(RoomSchema, { maxItems: 50 }),
    handoffs: Type.Array(HandoffRecordSchema, { maxItems: 100 }),
  },
  { additionalProperties: false },
);

export type CoordinationData = {
  version: 1;
  orchestratorAgentId: string | null;
  rooms: Room[];
  handoffs: HandoffRecord[];
};

export const RoomSendResultSchema = Type.Object(
  {
    agentId: NonEmptyString,
    sessionKey: NonEmptyString,
    runId: Type.Optional(NonEmptyString),
    status: NonEmptyString,
  },
  { additionalProperties: false },
);

export type RoomSendResult = {
  agentId: string;
  sessionKey: string;
  runId?: string;
  status: string;
};

// ----- coordination.get / coordination.setOrchestrator -----

export const CoordinationGetParamsSchema = Type.Object(
  {},
  { additionalProperties: false },
);

export type CoordinationGetParams = Record<string, never>;

export const CoordinationGetResultSchema = Type.Object(
  {
    coordination: CoordinationDataSchema,
  },
  { additionalProperties: false },
);

export type CoordinationGetResult = {
  coordination: CoordinationData;
};

export const CoordinationSetOrchestratorParamsSchema = Type.Object(
  {
    /** `null` clears the orchestrator. */
    agentId: Type.Union([NonEmptyString, Type.Null()]),
  },
  { additionalProperties: false },
);

export type CoordinationSetOrchestratorParams = {
  agentId: string | null;
};

export const CoordinationSetOrchestratorResultSchema = Type.Object(
  {
    coordination: CoordinationDataSchema,
  },
  { additionalProperties: false },
);

export type CoordinationSetOrchestratorResult = {
  coordination: CoordinationData;
};

// ----- rooms.* -----

export const RoomsCreateParamsSchema = Type.Object(
  {
    name: NonEmptyString,
    memberAgentIds: Type.Array(NonEmptyString, { minItems: 2, maxItems: 12 }),
    defaultAgentId: Type.Optional(NonEmptyString),
    locale: Type.Optional(CoordinationLocaleSchema),
  },
  { additionalProperties: false },
);

export type RoomsCreateParams = {
  name: string;
  memberAgentIds: string[];
  defaultAgentId?: string;
  locale?: CoordinationLocale;
};

export const RoomsCreateResultSchema = Type.Object(
  {
    room: RoomSchema,
  },
  { additionalProperties: false },
);

export type RoomsCreateResult = {
  room: Room;
};

export const RoomsPatchParamsSchema = Type.Object(
  {
    roomId: NonEmptyString,
    name: Type.Optional(NonEmptyString),
    defaultAgentId: Type.Optional(NonEmptyString),
    addAgentIds: Type.Optional(Type.Array(NonEmptyString, { maxItems: 12 })),
    removeAgentIds: Type.Optional(Type.Array(NonEmptyString, { maxItems: 12 })),
  },
  { additionalProperties: false },
);

export type RoomsPatchParams = {
  roomId: string;
  name?: string;
  defaultAgentId?: string;
  addAgentIds?: string[];
  removeAgentIds?: string[];
};

export const RoomsPatchResultSchema = Type.Object(
  {
    room: RoomSchema,
  },
  { additionalProperties: false },
);

export type RoomsPatchResult = {
  room: Room;
};

export const RoomsDeleteParamsSchema = Type.Object(
  {
    roomId: NonEmptyString,
    deleteSessions: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export type RoomsDeleteParams = {
  roomId: string;
  deleteSessions?: boolean;
};

export const RoomsDeleteResultSchema = Type.Object(
  {
    ok: Type.Literal(true),
  },
  { additionalProperties: false },
);

export type RoomsDeleteResult = {
  ok: true;
};

export const RoomsSendParamsSchema = Type.Object(
  {
    roomId: NonEmptyString,
    message: NonEmptyString,
    /** Missing or empty sends to the room's default bot. */
    toAgentIds: Type.Optional(Type.Array(NonEmptyString, { maxItems: 12 })),
  },
  { additionalProperties: false },
);

export type RoomsSendParams = {
  roomId: string;
  message: string;
  toAgentIds?: string[];
};

export const RoomsSendResultSchema = Type.Object(
  {
    results: Type.Array(RoomSendResultSchema),
  },
  { additionalProperties: false },
);

export type RoomsSendResult = {
  results: RoomSendResult[];
};

// ----- coordination.changed -----

export const COORDINATION_CHANGE_KINDS = ["rooms", "handoff", "orchestrator"] as const;

export type CoordinationChangeKind = (typeof COORDINATION_CHANGE_KINDS)[number];

export const CoordinationChangedEventSchema = Type.Object(
  {
    kind: Type.String({ enum: [...COORDINATION_CHANGE_KINDS] }),
    coordination: CoordinationDataSchema,
  },
  { additionalProperties: false },
);

export type CoordinationChangedEvent = {
  kind: CoordinationChangeKind;
  coordination: CoordinationData;
};

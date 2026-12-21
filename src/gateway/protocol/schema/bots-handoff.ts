import { Type } from "typebox";
import {
  CoordinationLocaleSchema,
  HandoffRecordSchema,
  type HandoffRecord,
} from "./coordination.js";
import { NonEmptyString } from "./primitives.js";

// bots.handoff (spec §8.4): hand a conversation from one bot to another.

export const BotsHandoffParamsSchema = Type.Object(
  {
    toAgentId: NonEmptyString,
    /** The spec's bound (§8.4): 1-8000 characters. */
    message: Type.String({ minLength: 1, maxLength: 8000 }),
    fromAgentId: Type.Optional(NonEmptyString),
    quote: Type.Optional(Type.String({ maxLength: 4000 })),
    locale: Type.Optional(CoordinationLocaleSchema),
    /** 交给总管：prepend the coordinator dispatch line to the brief. */
    coordinator: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export type BotsHandoffParams = {
  toAgentId: string;
  message: string;
  fromAgentId?: string;
  quote?: string;
  locale?: "en" | "zh-CN";
  coordinator?: boolean;
};

export const BotsHandoffResultSchema = Type.Object(
  {
    handoff: HandoffRecordSchema,
  },
  { additionalProperties: false },
);

export type BotsHandoffResult = {
  handoff: HandoffRecord;
};

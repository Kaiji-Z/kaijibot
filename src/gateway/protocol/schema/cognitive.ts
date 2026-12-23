import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// The cognitive stores are filed per agent and per user; both names become a path segment under
// the store directory, so the handler checks each value on its own on top of this shape.

const CognitiveStoreTargetFields = {
  agentId: Type.Optional(NonEmptyString),
  userId: Type.Optional(NonEmptyString),
};

const CognitiveStoreTargetRequiredFields = {
  agentId: NonEmptyString,
  userId: NonEmptyString,
};

const strict = { additionalProperties: false } as const;

export const CognitiveStatusParamsSchema = Type.Object({}, strict);

export const CognitivePersonaListParamsSchema = Type.Object(CognitiveStoreTargetFields, strict);

export const CognitivePersonaDetailParamsSchema = Type.Object(
  CognitiveStoreTargetRequiredFields,
  strict,
);

export const CognitiveInsightsListParamsSchema = Type.Object(
  {
    ...CognitiveStoreTargetRequiredFields,
    limit: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  strict,
);

/** What a reader said about an insight; the store keeps the same four values. */
export const CognitiveInsightFeedbackSchema = Type.Union([
  Type.Literal("positive"),
  Type.Literal("negative"),
  Type.Literal("neutral"),
  Type.Literal("engaged"),
]);

export const CognitiveInsightsFeedbackParamsSchema = Type.Object(
  {
    ...CognitiveStoreTargetRequiredFields,
    id: NonEmptyString,
    feedback: CognitiveInsightFeedbackSchema,
    userResponse: Type.Optional(Type.String()),
  },
  strict,
);

export const CognitiveEvolutionListParamsSchema = Type.Object(
  CognitiveStoreTargetRequiredFields,
  strict,
);

export const CognitiveEvolutionAuditParamsSchema = Type.Object(
  {
    operation: Type.Optional(NonEmptyString),
    actor: Type.Optional(NonEmptyString),
    since: Type.Optional(Type.Number()),
  },
  strict,
);

export const CognitiveCorrectionsListParamsSchema = Type.Object(
  CognitiveStoreTargetRequiredFields,
  strict,
);

export const CognitiveCorrectionsUsersParamsSchema = Type.Object(
  {
    agentId: NonEmptyString,
    userId: Type.Optional(NonEmptyString),
  },
  strict,
);

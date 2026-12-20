import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// The `ask_user` round trip (spec §8.8): the agent's tool registers a question, the operator
// answers it, the tool's wait resolves. Flat objects only — no Type.Union in the tool's input
// schema is a hard rule of the card, kept for these protocol schemas too.

export const QuestionAskParamsSchema = Type.Object(
  {
    question: Type.String({ minLength: 1, maxLength: 2000 }),
    options: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 6 }),
    ),
    timeoutMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 120 })),
    sessionKey: Type.Optional(NonEmptyString),
    agentId: Type.Optional(NonEmptyString),
    runId: Type.Optional(NonEmptyString),
  },
  { additionalProperties: false },
);

export const QuestionAnswerParamsSchema = Type.Object(
  {
    id: NonEmptyString,
    answer: Type.String({ minLength: 1, maxLength: 4000 }),
  },
  { additionalProperties: false },
);

export const QuestionWaitParamsSchema = Type.Object(
  {
    id: NonEmptyString,
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 300_000 })),
  },
  { additionalProperties: false },
);

export const QuestionCancelParamsSchema = Type.Object(
  {
    id: NonEmptyString,
    reason: Type.Optional(NonEmptyString),
  },
  { additionalProperties: false },
);

export type QuestionAskParams = {
  question: string;
  options?: string[];
  timeoutMinutes?: number;
  sessionKey?: string;
  agentId?: string;
  runId?: string;
};

export type QuestionAnswerParams = {
  id: string;
  answer: string;
};

export type QuestionWaitParams = {
  id: string;
  timeoutMs?: number;
};

export type QuestionCancelParams = {
  id: string;
  reason?: string;
};

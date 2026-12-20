import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// "Needs you" registry (spec §8.2): one in-memory registry that folds approval, pairing,
// question and run-outcome events into attention items surfaced to operator clients.

export const ATTENTION_KINDS = [
  "approval.exec",
  "approval.plugin",
  "pairing",
  "question",
  "run.error",
  "run.done",
  "handoff.done",
] as const;

export type AttentionKind = (typeof ATTENTION_KINDS)[number];

export const ATTENTION_STATUSES = ["open", "acknowledged", "resolved"] as const;

export type AttentionStatus = (typeof ATTENTION_STATUSES)[number];

export const ATTENTION_CHANGE_REASONS = [
  "added",
  "updated",
  "acknowledged",
  "resolved",
  "removed",
] as const;

export type AttentionChangeReason = (typeof ATTENTION_CHANGE_REASONS)[number];

const AttentionExecDetailSchema = Type.Object(
  {
    kind: Type.Literal("approval.exec"),
    approvalId: NonEmptyString,
    command: Type.String(),
    cwd: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

const AttentionPluginDetailSchema = Type.Object(
  {
    kind: Type.Literal("approval.plugin"),
    approvalId: NonEmptyString,
    pluginId: Type.Optional(Type.String()),
    packageName: Type.Optional(Type.String()),
    severity: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

const AttentionPairingDetailSchema = Type.Object(
  {
    kind: Type.Literal("pairing"),
    requestId: NonEmptyString,
    source: Type.String({ enum: ["device", "node"] }),
    displayName: Type.Optional(Type.String()),
    platform: Type.Optional(Type.String()),
    clientId: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

const AttentionQuestionDetailSchema = Type.Object(
  {
    kind: Type.Literal("question"),
    questionId: NonEmptyString,
    question: Type.String(),
    options: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);

const AttentionRunErrorDetailSchema = Type.Object(
  {
    kind: Type.Literal("run.error"),
    errorMessage: Type.String(),
  },
  { additionalProperties: false },
);

const AttentionRunDoneDetailSchema = Type.Object(
  {
    kind: Type.Literal("run.done"),
    durationMs: Type.Integer({ minimum: 0 }),
    preview: Type.Optional(Type.String()),
    // The client uses it to keep the §4.5 promise: a run's final reply stays silent when the
    // “done” item already notified.
    runId: Type.Optional(NonEmptyString),
  },
  { additionalProperties: false },
);

const AttentionHandoffDoneDetailSchema = Type.Object(
  {
    kind: Type.Literal("handoff.done"),
    handoffId: NonEmptyString,
    fromAgentId: Type.Optional(Type.String()),
    toAgentId: NonEmptyString,
    outcome: Type.String({ enum: ["done", "failed", "aborted"] }),
    runId: Type.Optional(NonEmptyString),
  },
  { additionalProperties: false },
);

export const AttentionDetailSchema = Type.Union([
  AttentionExecDetailSchema,
  AttentionPluginDetailSchema,
  AttentionPairingDetailSchema,
  AttentionQuestionDetailSchema,
  AttentionRunErrorDetailSchema,
  AttentionRunDoneDetailSchema,
  AttentionHandoffDoneDetailSchema,
]);

export type AttentionDetail = {
  kind: AttentionKind;
  approvalId?: string;
  command?: string;
  cwd?: string;
  pluginId?: string;
  packageName?: string;
  severity?: string;
  requestId?: string;
  source?: "device" | "node";
  displayName?: string;
  platform?: string;
  clientId?: string;
  questionId?: string;
  question?: string;
  options?: string[];
  errorMessage?: string;
  durationMs?: number;
  preview?: string;
  handoffId?: string;
  fromAgentId?: string;
  toAgentId?: string;
  outcome?: "done" | "failed" | "aborted";
  runId?: string;
};

export const AttentionItemSchema = Type.Object(
  {
    id: NonEmptyString,
    kind: Type.String({ enum: [...ATTENTION_KINDS] }),
    status: Type.String({ enum: [...ATTENTION_STATUSES] }),
    agentId: Type.Optional(Type.String()),
    createdAtMs: Type.Integer({ minimum: 0 }),
    updatedAtMs: Type.Integer({ minimum: 0 }),
    detail: AttentionDetailSchema,
  },
  { additionalProperties: false },
);

export type AttentionItem = {
  id: string;
  kind: AttentionKind;
  status: AttentionStatus;
  agentId?: string;
  createdAtMs: number;
  updatedAtMs: number;
  detail: AttentionDetail;
};

export const AttentionListParamsSchema = Type.Object(
  {
    status: Type.Optional(Type.String({ enum: ["open", "all"] })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  { additionalProperties: false },
);

export type AttentionListParams = {
  status?: "open" | "all";
  limit?: number;
};

export const AttentionListResultSchema = Type.Object(
  {
    items: Type.Array(AttentionItemSchema),
  },
  { additionalProperties: false },
);

export type AttentionListResult = {
  items: AttentionItem[];
};

export const AttentionAckParamsSchema = Type.Object(
  { id: NonEmptyString },
  { additionalProperties: false },
);

export type AttentionAckParams = {
  id: string;
};

export const AttentionAckResultSchema = Type.Object(
  {
    ok: Type.Literal(true),
    item: AttentionItemSchema,
  },
  { additionalProperties: false },
);

export type AttentionAckResult = {
  ok: true;
  item: AttentionItem;
};

export const AttentionChangedEventSchema = Type.Object(
  {
    item: AttentionItemSchema,
    reason: Type.String({ enum: [...ATTENTION_CHANGE_REASONS] }),
  },
  { additionalProperties: false },
);

export type AttentionChangedEvent = {
  item: AttentionItem;
  reason: AttentionChangeReason;
};

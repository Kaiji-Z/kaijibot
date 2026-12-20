import { ErrorCodes, errorShape, formatValidationErrors } from "../protocol/index.js";
import {
  validateQuestionAnswerParams,
  validateQuestionAskParams,
  validateQuestionCancelParams,
  validateQuestionWaitParams,
} from "../protocol/index.js";
import type { GatewayRequestHandlers } from "./types.js";

// The `ask_user` round trip on the gateway side (spec §8.8). `question.ask`/`wait`/`cancel`
// belong to the agent (the same client class the exec approvals use); `question.answer` is the
// operator's. The manager lives on the request context (server-runtime-state creates it and
// wires its announcements into the attention pipeline).

const WAIT_CAP_MS = 300_000;

export const questionHandlers: GatewayRequestHandlers = {
  "question.ask": async ({ params, respond, context }) => {
    if (!validateQuestionAskParams(params)) {
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.INVALID_REQUEST,
          `invalid question.ask params: ${formatValidationErrors(validateQuestionAskParams.errors)}`,
        ),
      );
      return;
    }
    const p = params as {
      question: string;
      options?: string[];
      timeoutMinutes?: number;
      sessionKey?: string;
      agentId?: string;
      runId?: string;
    };
    const record = context.questionManager.ask({
      question: p.question,
      ...(p.options ? { options: p.options } : {}),
      ...(p.timeoutMinutes !== undefined ? { timeoutMinutes: p.timeoutMinutes } : {}),
      ...(p.sessionKey ? { sessionKey: p.sessionKey } : {}),
      ...(p.agentId ? { agentId: p.agentId } : {}),
      ...(p.runId ? { runId: p.runId } : {}),
    });
    respond(true, { id: record.id, expiresAtMs: record.expiresAtMs }, undefined);
  },
  "question.wait": async ({ params, respond, context }) => {
    if (!validateQuestionWaitParams(params)) {
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.INVALID_REQUEST,
          `invalid question.wait params: ${formatValidationErrors(validateQuestionWaitParams.errors)}`,
        ),
      );
      return;
    }
    const p = params as { id: string; timeoutMs?: number };
    const timeoutMs = Math.min(p.timeoutMs ?? WAIT_CAP_MS, WAIT_CAP_MS);
    try {
      const outcome = await context.questionManager.wait(p.id, timeoutMs);
      respond(
        true,
        outcome.status === "answered"
          ? { status: "answered", answer: outcome.answer }
          : { status: outcome.status },
        undefined,
      );
    } catch (err) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, String(err)));
    }
  },
  "question.answer": async ({ params, respond, context }) => {
    if (!validateQuestionAnswerParams(params)) {
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.INVALID_REQUEST,
          `invalid question.answer params: ${formatValidationErrors(validateQuestionAnswerParams.errors)}`,
        ),
      );
      return;
    }
    const p = params as { id: string; answer: string };
    const answered = context.questionManager.answer(p.id, p.answer);
    if (!answered) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "unknown question id"));
      return;
    }
    respond(true, { ok: true }, undefined);
  },
  "question.cancel": async ({ params, respond, context }) => {
    if (!validateQuestionCancelParams(params)) {
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.INVALID_REQUEST,
          `invalid question.cancel params: ${formatValidationErrors(validateQuestionCancelParams.errors)}`,
        ),
      );
      return;
    }
    const p = params as { id: string };
    const cancelled = context.questionManager.cancel(p.id);
    if (!cancelled) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "unknown question id"));
      return;
    }
    respond(true, { ok: true }, undefined);
  },
};

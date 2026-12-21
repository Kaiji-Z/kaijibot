import { Type } from "typebox";
import type { AgentToolResult } from "../../agent-engine/types.js";
import { textResult } from "./common.js";
import type { AnyAgentTool } from "./common.js";
import { callGatewayTool } from "./gateway.js";

// The `ask_user` tool (spec §8.8): the run stops until the user answers or the question times
// out. The line is the exec approval's — `callGatewayTool` to the gateway — but the abort
// shortcoming of that line is not repeated: the loop hands the tool the run's AbortSignal
// (agent-engine/tool-runtime.ts passes it as the third execute argument), and this tool races
// the wait against it, cancels the question on abort, and rejects so the run can end.

export const AskUserSchema = Type.Object({
  question: Type.String({
    minLength: 1,
    maxLength: 2000,
    description: "What you want to ask the user. Plain text, one question.",
  }),
  options: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
      maxItems: 6,
      description: "Up to 6 short answers the user can pick with one tap.",
    }),
  ),
  timeoutMinutes: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 120,
      description: "Give up after this many minutes (default 30).",
    }),
  ),
});

const WAIT_POLL_TIMEOUT_MS = 300_000;
/**
 * The transport outlives the gateway's own wait on purpose: `callGateway` arms its timer
 * before the socket connects, so an equal server-side deadline always lost the race and every
 * question longer than one poll ended with a raw transport timeout at the 5-minute mark
 * (found in review; the live tests had only used a one-minute question).
 */
const WAIT_POLL_MARGIN_MS = 5_000;

export function createAskUserTool(deps?: { sessionKey?: string; agentId?: string }): AnyAgentTool {
  return {
    name: "ask_user",
    label: "Ask the user",
    description:
      "Ask the user a question and wait for the answer. Use it when a decision is yours to ask for: " +
      "which of two approaches to take, a missing parameter only the user knows, whether to proceed with a " +
      "destructive step. The turn pauses until the user answers or the timeout elapses — do not call it for " +
      "questions you can answer yourself.",
    parameters: AskUserSchema,
    async execute(_toolCallId, rawParams, signal): Promise<AgentToolResult<{ status: string }>> {
      const params = rawParams as {
        question: string;
        options?: string[];
        timeoutMinutes?: number;
      };
      const registered = (await callGatewayTool<{
        id?: string;
        expiresAtMs?: number;
      }>(
        "question.ask",
        { timeoutMs: 30_000 },
        {
          question: params.question,
          ...(params.options ? { options: params.options } : {}),
          ...(params.timeoutMinutes !== undefined ? { timeoutMinutes: params.timeoutMinutes } : {}),
          ...(deps?.sessionKey ? { sessionKey: deps.sessionKey } : {}),
          ...(deps?.agentId ? { agentId: deps.agentId } : {}),
        },
        { expectFinal: false },
      )) as { id?: string; expiresAtMs?: number };
      const id = registered.id;
      if (!id) {
        return textResult("ask_user failed: the gateway returned no question id.", {
          status: "failed",
        });
      }
      const deadlineMs =
        typeof registered.expiresAtMs === "number"
          ? registered.expiresAtMs
          : Date.now() + (params.timeoutMinutes ?? 30) * 60_000;

      const abortPromise = signal
        ? new Promise<never>((_, reject) => {
            if (signal.aborted) {
              reject(new Error("Operation aborted"));
              return;
            }
            signal.addEventListener("abort", () => reject(new Error("Operation aborted")), {
              once: true,
            });
          })
        : null;

      // `question.wait` long-polls; each poll is capped by the gateway, so loop until the
      // question's own deadline passes (§8.8: the tool stays put until answered or timed out).
      for (;;) {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs <= 0) {
          break;
        }
        const pollMs = Math.min(WAIT_POLL_TIMEOUT_MS, remainingMs);
        const waitPromise = callGatewayTool<{ status: string; answer?: string }>(
          "question.wait",
          { timeoutMs: pollMs + WAIT_POLL_MARGIN_MS },
          { id, timeoutMs: pollMs },
        );
        let outcome: { status: string; answer?: string };
        try {
          outcome = abortPromise
            ? await Promise.race([waitPromise, abortPromise])
            : await waitPromise;
        } catch (err) {
          if (signal?.aborted) {
            // The run was stopped (§8.8): close the question so no card lingers behind a dead run.
            void callGatewayTool("question.cancel", { timeoutMs: 10_000 }, { id }).catch(() => {});
          }
          throw err;
        }
        if (outcome.status === "answered" && typeof outcome.answer === "string") {
          return textResult(`The user answered: "${outcome.answer}"`, { status: "answered" });
        }
        if (outcome.status === "cancelled") {
          return textResult("The question was cancelled before an answer arrived.", {
            status: "cancelled",
          });
        }
        // A poll-level timeout loops around; the real timeout is the question's deadline.
      }

      return textResult(
        `The user did not answer within ${params.timeoutMinutes ?? 30} minutes. ` +
          "Do not ask again right now: either proceed with the safest reasonable choice and say what you assumed, " +
          "or finish and state what is blocked.",
        { status: "timeout" },
      );
    },
  };
}

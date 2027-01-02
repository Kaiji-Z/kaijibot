import { resolveAcpConversation } from "../../acp/control-plane/agent-default.js";
import { resolveAcpBackendModels } from "../../acp/control-plane/backend-models.js";
import { getAcpSessionManager } from "../../acp/control-plane/manager.js";
import { formatAcpRuntimeErrorText } from "../../acp/runtime/error-text.js";
import { AcpRuntimeError, toAcpRuntimeError } from "../../acp/runtime/errors.js";
import { listAcpRuntimeBackends } from "../../acp/runtime/registry.js";
import { loadConfig } from "../../config/config.js";
import { updateSessionStore } from "../../config/sessions/store.js";
import { applyModelOverrideToSessionEntry } from "../../sessions/model-overrides.js";
import {
  ErrorCodes,
  errorShape,
  validateAcpBackendModelsParams,
  validateAcpBackendsParams,
  validateAcpSessionModelParams,
  validateAcpSessionModelsParams,
} from "../protocol/index.js";
import { resolveGatewaySessionStoreTarget } from "../session-utils.js";
import { emitSessionsChanged } from "./sessions.js";
import type { GatewayRequestHandlers } from "./types.js";
import { assertValidParams } from "./validation.js";

// The Control UI's model picker on a conversation that runs on a vendor's agent (C2,
// .goal/SPEC-antigravity-quota.md): what `/acp model` lists and does, over the gateway.
// `acp.session.models` says whether the conversation comes to the vendor (switched to it, or
// its bot configured for it) and lists the account's models as the session's agent states them;
// `acp.session.model` switches the live session to one of them and keeps the choice with the
// conversation, as `/model <vendor>/<model>` leaves it. A conversation that does not run on a
// vendor's agent is told so — nothing is started for it; the way there is the `/model` command.
//
// The picker's agent row (.goal/SPEC-model-picker-vendor.md): `acp.backends` names the registered
// backends — one agent each; `acp.backend.models` reads a vendor's models for a conversation that
// does not run on it yet (a probe session lists them and is closed again — read, never moved;
// control-plane/backend-models.ts). Its `ok: false` answers are successes here: the picker shows
// the reason and the way on, where a failed request would read as a broken picker.

function readSessionKey(params: unknown): string | null {
  const raw = (params as { sessionKey?: unknown } | null)?.sessionKey;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function readBackendId(params: unknown): string {
  const raw = (params as { backend?: unknown } | null)?.backend;
  return typeof raw === "string" ? raw.trim() : "";
}

export const acpSessionHandlers: GatewayRequestHandlers = {
  "acp.session.models": async ({ params, respond }) => {
    if (!assertValidParams(params, validateAcpSessionModelsParams, "acp.session.models", respond)) {
      return;
    }
    const sessionKey = readSessionKey(params) ?? "";
    const cfg = loadConfig();
    const conversation = resolveAcpConversation({ cfg, sessionKey });
    if (!conversation) {
      respond(true, { conversation: null }, undefined);
      return;
    }
    const backend = conversation.backend;
    const named = {
      conversation: conversation.kind,
      ...(backend ? { backend } : {}),
    };
    const manager = getAcpSessionManager();
    // Before the conversation's first message on a configured bot there is no session to read
    // the account's models off; said in so many words, not as the failure it would read as.
    if (manager.resolveSession({ cfg, sessionKey }).kind !== "ready") {
      respond(
        true,
        { ...named, current: null, models: [], reason: "ACP_SESSION_NOT_FOUND" },
        undefined,
      );
      return;
    }
    try {
      const listed = await manager.listSessionModels({ cfg, sessionKey });
      respond(
        true,
        {
          ...named,
          current: listed?.current ?? null,
          models: listed?.models ?? [],
        },
        undefined,
      );
    } catch (error) {
      // The session's models cannot be read now: the vendor is named, its models are not.
      const runtimeError = toAcpRuntimeError({
        error,
        fallbackCode: "ACP_TURN_FAILED",
        fallbackMessage: "Could not read the session's models.",
      });
      respond(true, { ...named, current: null, models: [], reason: runtimeError.code }, undefined);
    }
  },

  "acp.session.model": async ({ params, respond, context }) => {
    if (!assertValidParams(params, validateAcpSessionModelParams, "acp.session.model", respond)) {
      return;
    }
    const sessionKey = readSessionKey(params) ?? "";
    const model = String((params as { model?: unknown }).model ?? "").trim();
    const cfg = loadConfig();
    const conversation = resolveAcpConversation({ cfg, sessionKey });
    if (!conversation) {
      respond(
        false,
        undefined,
        errorShape(
          ErrorCodes.INVALID_REQUEST,
          "This conversation does not run on a vendor's agent. Move it there with `/model <vendor>/<model>`.",
        ),
      );
      return;
    }
    const backend = conversation.backend;
    const manager = getAcpSessionManager();
    try {
      // The account's models: an id that is none of them is refused here, with the list. An
      // agent that lists none (ACP_BACKEND_UNSUPPORTED_CONTROL) takes the id as it is named.
      let listed: Awaited<ReturnType<typeof manager.listSessionModels>> | null = null;
      try {
        listed = await manager.listSessionModels({ cfg, sessionKey });
      } catch (error) {
        const runtimeError = toAcpRuntimeError({
          error,
          fallbackCode: "ACP_BACKEND_UNSUPPORTED_CONTROL",
          fallbackMessage: "The backend lists no models.",
        });
        if (runtimeError.code !== "ACP_BACKEND_UNSUPPORTED_CONTROL") {
          throw runtimeError;
        }
      }
      if (listed && !listed.models.some((entry) => entry.id === model)) {
        respond(
          false,
          undefined,
          errorShape(
            ErrorCodes.INVALID_REQUEST,
            [
              `\`${model}\` is not one of the models ${backend ?? "the vendor"} offers. Its models:`,
              ...listed.models.map(
                (entry) => `- ${entry.id}${entry.name ? ` — ${entry.name}` : ""}`,
              ),
            ].join("\n"),
          ),
        );
        return;
      }
      await manager.setSessionConfigOption({ cfg, sessionKey, key: "model", value: model });
    } catch (error) {
      const runtimeError =
        error instanceof AcpRuntimeError
          ? error
          : toAcpRuntimeError({
              error,
              fallbackCode: "ACP_SESSION_INIT_FAILED",
              fallbackMessage: "ACP session could not switch the model.",
            });
      respond(
        false,
        undefined,
        errorShape(ErrorCodes.INVALID_REQUEST, formatAcpRuntimeErrorText(runtimeError), {
          details: { reason: runtimeError.code },
        }),
      );
      return;
    }

    // KaijiBot's side: the conversation's entry names the model, as `/model <vendor>/<model>`
    // leaves it — a session that has to start again starts on it. A store that cannot be
    // written does not undo the switch; the session runs the model.
    let entryWritten = false;
    if (backend) {
      try {
        const { storePath } = resolveGatewaySessionStoreTarget({ cfg, key: sessionKey });
        await updateSessionStore(storePath, (store) => {
          const entry = store[sessionKey];
          if (!entry) {
            return;
          }
          const { updated } = applyModelOverrideToSessionEntry({
            entry,
            selection: { provider: backend, model },
          });
          if (updated) {
            entry.updatedAt = Date.now();
            entryWritten = true;
          }
        });
      } catch {
        // The switch itself succeeded; the entry catches up on the next `/model`.
      }
    }
    respond(true, { ok: true, ...(backend ? { backend } : {}), model }, undefined);
    // The page's model chip follows the row through `sessions.changed`, as after a pick on
    // KaijiBot's own side (`sessions.patch`).
    if (entryWritten) {
      emitSessionsChanged(context, { sessionKey, reason: "patch" });
    }
  },

  "acp.backends": async ({ params, respond }) => {
    if (!assertValidParams(params, validateAcpBackendsParams, "acp.backends", respond)) {
      return;
    }
    respond(true, { backends: listAcpRuntimeBackends() }, undefined);
  },

  "acp.backend.models": async ({ params, respond }) => {
    if (!assertValidParams(params, validateAcpBackendModelsParams, "acp.backend.models", respond)) {
      return;
    }
    const sessionKey = readSessionKey(params) ?? "";
    const backend = readBackendId(params);
    const cfg = loadConfig();
    const answer = await resolveAcpBackendModels({
      cfg,
      sessionKey,
      backend,
      manager: getAcpSessionManager(),
    });
    // No `sessions.changed`: a reading moves nothing. A probe's meta comes and goes before this
    // answers, and the conversation's row is not what changed.
    respond(true, answer, undefined);
  },
};

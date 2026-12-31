import { loadConfig } from "../../config/config.js";
import {
  ErrorCodes,
  errorShape,
  validateUiUsersCreateParams,
  validateUiUsersListParams,
  validateUiUsersRemoveParams,
  validateUiUsersRenameParams,
} from "../protocol/index.js";
import { isMultiUserEnabled, type UiUsersResult, type UiUsersStore } from "../ui-users.js";
import type { GatewayRequestHandlers, RespondFn } from "./types.js";
import { assertValidParams } from "./validation.js";

// The Control UI user registry methods (U1, .goal/SPEC-needs-you-activity.md §3): list, create,
// rename, remove — all under operator.admin (method-scopes.ts). With the multi-user switch off
// (`gateway.controlUi.multiUser: false`) every one of them answers 不支持, and nothing is
// written; the rest of the gateway behaves exactly as before the switch existed.

function respondUnsupported(respond: RespondFn): void {
  respond(
    false,
    undefined,
    errorShape(ErrorCodes.INVALID_REQUEST, "not supported: gateway.controlUi.multiUser is off", {
      details: { reason: "MULTI_USER_OFF" },
    }),
  );
}

function respondNoStore(respond: RespondFn): void {
  respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, "user registry is not available"));
}

function respondResult(respond: RespondFn, result: UiUsersResult): void {
  if (!result.ok) {
    respond(
      false,
      undefined,
      errorShape(ErrorCodes.INVALID_REQUEST, result.message, {
        details: { reason: result.code },
      }),
    );
    return;
  }
  respond(true, { user: result.user, users: result.users }, undefined);
}

/** The store when the switch is on; an answer sent and null otherwise. */
function ready(context: { uiUsers?: UiUsersStore }, respond: RespondFn): UiUsersStore | null {
  if (!isMultiUserEnabled(loadConfig())) {
    respondUnsupported(respond);
    return null;
  }
  const store = context.uiUsers;
  if (!store) {
    respondNoStore(respond);
    return null;
  }
  return store;
}

export const uiUsersHandlers: GatewayRequestHandlers = {
  "ui.users.list": async ({ params, respond, context }) => {
    const store = ready(context, respond);
    if (!store) {
      return;
    }
    if (!assertValidParams(params, validateUiUsersListParams, "ui.users.list", respond)) {
      return;
    }
    respond(true, { users: await store.list() }, undefined);
  },
  "ui.users.create": async ({ params, respond, context }) => {
    const store = ready(context, respond);
    if (!store) {
      return;
    }
    if (!assertValidParams(params, validateUiUsersCreateParams, "ui.users.create", respond)) {
      return;
    }
    const p = params as { name: string };
    respondResult(respond, await store.create(p.name));
  },
  "ui.users.rename": async ({ params, respond, context }) => {
    const store = ready(context, respond);
    if (!store) {
      return;
    }
    if (!assertValidParams(params, validateUiUsersRenameParams, "ui.users.rename", respond)) {
      return;
    }
    const p = params as { id: string; name: string };
    respondResult(respond, await store.rename(p.id, p.name));
  },
  "ui.users.remove": async ({ params, respond, context }) => {
    const store = ready(context, respond);
    if (!store) {
      return;
    }
    if (!assertValidParams(params, validateUiUsersRemoveParams, "ui.users.remove", respond)) {
      return;
    }
    const p = params as { id: string };
    const result = await store.remove(p.id);
    if (!result.ok) {
      respondResult(respond, result);
      return;
    }
    respond(true, { users: result.users }, undefined);
  },
};

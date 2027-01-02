import type { KaijiBotConfig } from "../../config/config.js";
import { logVerbose } from "../../globals.js";
import { resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import { normalizeText } from "../normalize-text.js";
import { resolveAcpAgentPolicyError, resolveAcpDispatchPolicyError } from "../policy.js";
import { toAcpRuntimeError } from "../runtime/errors.js";
import { getAcpRuntimeBackend } from "../runtime/registry.js";
import {
  isDirectConversationSessionKey,
  resolveAcpConversation,
  startConversationAcpSession,
} from "./agent-default.js";
import type { AcpSessionResolution } from "./manager.types.js";

/**
 * 「先读后搬」(.goal/SPEC-model-picker-vendor.md §3.2): the account's models, read for a
 * conversation that does not run on the vendor yet — without moving it there. A vendor's models
 * are stated by a live session (`AcpRuntime.listModels` takes a handle), so a conversation of the
 * embedded loop has none to read: a probe session starts on the named backend, lists, and is
 * closed again with its state discarded, as a release closes a session. The conversation moves
 * only when a model is picked, by the `/model <vendor>/<model>` command.
 */

export type AcpBackendModelsManager = Pick<
  import("./manager.js").AcpSessionManager,
  "initializeSession" | "resolveSession" | "listSessionModels" | "closeSession"
>;

export type AcpBackendModel = { id: string; name?: string };

/** What a vendor says of itself when its session could not start: a sign-in, an install. */
export type AcpBackendDoctor = {
  ok: boolean;
  code?: string;
  message: string;
  installCommand?: string;
};

export type AcpBackendModelsAnswer =
  | {
      ok: true;
      backend: string;
      models: AcpBackendModel[];
      /** The model the conversation's own session runs on the vendor; null when it runs on none. */
      current: string | null;
      /** Where the list was read: the conversation's live session, a fresh reading, or the cache. */
      source: "session" | "cache" | "probe";
    }
  | {
      ok: false;
      backend: string;
      models: [];
      reason: string;
      message: string;
      doctor?: AcpBackendDoctor;
    };

/** How long a reading stands: the account's models change rarely, and a probe is a vendor process. */
export const ACP_BACKEND_MODELS_TTL_MS = 10 * 60_000;

type CacheEntry = { models: AcpBackendModel[]; at: number };

// The models are the account's, not a conversation's: one list per backend.
const cacheByBackend = new Map<string, CacheEntry>();

function freshReading(backendId: string, now: () => number): AcpBackendModel[] | null {
  const entry = cacheByBackend.get(backendId);
  if (!entry) {
    return null;
  }
  if (now() - entry.at >= ACP_BACKEND_MODELS_TTL_MS) {
    cacheByBackend.delete(backendId);
    return null;
  }
  return entry.models;
}

function rememberReading(backendId: string, models: AcpBackendModel[], now: () => number): void {
  cacheByBackend.set(backendId, { models, at: now() });
}

/** The resolution as a ready session on this backend; null when it is none, or another backend's. */
function sessionOnBackend(
  resolution: AcpSessionResolution,
  backendId: string,
): Extract<AcpSessionResolution, { kind: "ready" }> | null {
  if (resolution.kind !== "ready" || resolution.meta.backend.toLowerCase() !== backendId) {
    return null;
  }
  return resolution;
}

/** Whether the conversation's turns run on this backend: switched to it, or its bot configured for it. */
function conversationRunsOnBackend(
  cfg: KaijiBotConfig,
  sessionKey: string,
  backendId: string,
): boolean {
  const conversation = resolveAcpConversation({ cfg, sessionKey });
  if (!conversation) {
    return false;
  }
  return (conversation.backend ?? cfg.acp?.backend ?? "").toLowerCase() === backendId;
}

/**
 * Closes the session the probe left on this backend — unless the conversation came to run on the
 * backend meanwhile (a `/model <vendor>/<model>` picked while it listed: the switch reuses the
 * probe's session and keeps it). No session left, nothing closed.
 */
async function closeProbe(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  backendId: string;
  manager: AcpBackendModelsManager;
}): Promise<void> {
  const { cfg, sessionKey, backendId, manager } = params;
  const left = sessionOnBackend(manager.resolveSession({ cfg, sessionKey }), backendId);
  if (!left || conversationRunsOnBackend(cfg, sessionKey, backendId)) {
    return;
  }
  try {
    await manager.closeSession({
      cfg,
      sessionKey,
      reason: "model-probe",
      discardPersistentState: true,
      clearMeta: true,
      requireAcpSession: false,
      allowBackendUnavailable: true,
    });
  } catch (error) {
    logVerbose(
      `acp: the probe session of ${sessionKey} on ${backendId} was not closed: ${String(error)}`,
    );
  }
}

/** The vendor's own diagnosis of a session that could not start; undefined when it gives none. */
async function readDoctor(backendId: string): Promise<AcpBackendDoctor | undefined> {
  const runtime = getAcpRuntimeBackend(backendId)?.runtime;
  if (!runtime?.doctor) {
    return undefined;
  }
  try {
    const report = await runtime.doctor();
    return {
      ok: report.ok,
      ...(report.code ? { code: report.code } : {}),
      message: report.message,
      ...(report.installCommand ? { installCommand: report.installCommand } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * The models of a registered backend, for a conversation. Read off the conversation's own live
 * session when it has one on the backend, else off a fresh reading, else off a probe session
 * that is closed again before this answers. Nothing here moves the conversation. A backend that
 * is not registered, a policy that forbids dispatch and a session that cannot start are answers
 * too — the reason, and the vendor's own diagnosis when there is one — never a throw: the
 * picker shows the reason and the way on.
 */
export async function resolveAcpBackendModels(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  backend: string;
  manager: AcpBackendModelsManager;
  now?: () => number;
}): Promise<AcpBackendModelsAnswer> {
  const { cfg, sessionKey, manager } = params;
  const now = params.now ?? Date.now;
  const backendId = normalizeText(params.backend)?.toLowerCase() ?? "";
  const refuse = (
    reason: string,
    message: string,
    doctor?: AcpBackendDoctor,
  ): AcpBackendModelsAnswer =>
    doctor
      ? { ok: false, backend: backendId, models: [], reason, message, doctor }
      : { ok: false, backend: backendId, models: [], reason, message };

  if (!getAcpRuntimeBackend(backendId)) {
    return refuse(
      "ACP_BACKEND_MISSING",
      `ACP runtime backend "${backendId}" is not registered. Enable the plugin that provides it.`,
    );
  }

  let resolution: AcpSessionResolution = { kind: "none", sessionKey };
  try {
    resolution = manager.resolveSession({ cfg, sessionKey });
  } catch {
    // A resolution that cannot be read is no session to read from.
  }

  // The conversation's own session on the backend: read where the session runs, with its model.
  if (sessionOnBackend(resolution, backendId)) {
    try {
      const listed = await manager.listSessionModels({ cfg, sessionKey });
      rememberReading(backendId, listed.models, now);
      return {
        ok: true,
        backend: backendId,
        models: listed.models,
        current: listed.current ?? null,
        source: "session",
      };
    } catch (error) {
      // Not readable now; a fresh reading may still answer.
      logVerbose(
        `acp: the models of ${sessionKey} on ${backendId} were not read: ${String(error)}`,
      );
    }
  }

  const fresh = freshReading(backendId, now);
  if (fresh) {
    return { ok: true, backend: backendId, models: fresh, current: null, source: "cache" };
  }

  // A session on another backend is not probed around: the switch closes it first, and the
  // probe would find it and read the wrong vendor's models.
  if (resolution.kind === "ready") {
    return refuse(
      "ACP_SESSION_OTHER_BACKEND",
      `This conversation's vendor session runs on ${resolution.meta.backend}; its models are listed there.`,
    );
  }
  if (!isDirectConversationSessionKey(sessionKey)) {
    return refuse(
      "ACP_NOT_A_CONVERSATION",
      "Only a conversation with one interlocutor can run on a vendor's agent.",
    );
  }
  const policyError =
    resolveAcpDispatchPolicyError(cfg) ??
    resolveAcpAgentPolicyError(cfg, resolveAgentIdFromSessionKey(sessionKey));
  if (policyError) {
    return refuse(policyError.code, policyError.message);
  }

  try {
    const started = await startConversationAcpSession({ cfg, sessionKey, manager, backendId });
    if (!sessionOnBackend(started, backendId)) {
      return refuse(
        "ACP_SESSION_INIT_FAILED",
        `${backendId}'s session did not start; there are no models to read.`,
      );
    }
    const listed = await manager.listSessionModels({ cfg, sessionKey });
    rememberReading(backendId, listed.models, now);
    return { ok: true, backend: backendId, models: listed.models, current: null, source: "probe" };
  } catch (error) {
    const runtimeError = toAcpRuntimeError({
      error,
      fallbackCode: "ACP_SESSION_INIT_FAILED",
      fallbackMessage: `Could not read ${backendId}'s models.`,
    });
    return refuse(runtimeError.code, runtimeError.message, await readDoctor(backendId));
  } finally {
    await closeProbe({ cfg, sessionKey, backendId, manager });
  }
}

export const __testing = {
  resetAcpBackendModelsCacheForTests(): void {
    cacheByBackend.clear();
  },
};

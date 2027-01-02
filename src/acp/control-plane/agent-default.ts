import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import type { KaijiBotConfig } from "../../config/config.js";
import type { AcpSessionRuntimeOptions, SessionEntry } from "../../config/sessions/types.js";
import { logVerbose } from "../../globals.js";
import { resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import { normalizeText } from "../normalize-text.js";
import { resolveAcpAgentPolicyError, resolveAcpDispatchPolicyError } from "../policy.js";
import { getAcpRuntimeBackend } from "../runtime/registry.js";
import { readAcpSessionEntry } from "../runtime/session-meta.js";
import type { AcpSessionResolution } from "./manager.types.js";
import { buildAcpSessionIdentityPrompt } from "./session-identity.js";

/**
 * Where a conversation comes to run on a vendor's agent: by being switched to it
 * (`/model <vendor>/<model>`, kept with the conversation in the session store), never by its
 * bot's configuration. Until 2027-01-02 a bot configured with `agents.list[].runtime.type =
 * "acp"` answered its own conversations on a vendor's agent from the first message, heartbeats
 * included; the operator ended that the same day — a bot runs KaijiBot's own agent, and the
 * vendor's is a conversation's own choice. That config key keeps its older meaning, the defaults
 * of a `bindings` entry of type acp (`acp-configured-binding-consumer.ts`), and is not read for
 * a conversation.
 */

/**
 * A conversation with one interlocutor: the main conversation, a direct conversation, the
 * Control UI's, the OpenAI-compatible HTTP surfaces' own (a named user, or one call), the
 * CLI's explicit session — and a heartbeat turn of any of these, which runs on its own
 * isolation of the conversation. A group, a scheduled job and a spawned session are not
 * started this way.
 */
export function isDirectConversationSessionKey(sessionKey: string): boolean {
  const match = /^agent:[^:]+:(.+)$/i.exec(sessionKey.trim());
  let tail = match?.[1] ?? "";
  if (tail.endsWith(":heartbeat")) {
    tail = tail.slice(0, -":heartbeat".length);
  }
  return (
    tail === "main" ||
    tail.startsWith("ui:") ||
    tail.includes("direct:") ||
    /^(?:openai|openresponses)(?:-user)?:/i.test(tail) ||
    tail.startsWith("explicit:")
  );
}

/** How a conversation comes to run on a vendor's agent: it was switched to it. */
export type AcpConversation = { kind: "switched"; backend: string };

/**
 * Where the turns of a conversation with one interlocutor run, as the dispatch reads it: on a
 * vendor's agent when the conversation was switched to one (`/model <vendor>/<model>`, kept with
 * the conversation in the session store as the embedded `/model` keeps a choice); otherwise —
 * null — the embedded loop's, whatever its bot's configuration says. A group, a job and a
 * spawned session are no conversation to switch; a policy that forbids dispatch ends the
 * question.
 */
export function resolveAcpConversation(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  /** The conversation's entry in the session store; read from the store when left out. */
  sessionEntry?: SessionEntry;
}): AcpConversation | null {
  if (resolveAcpDispatchPolicyError(params.cfg)) {
    return null;
  }
  if (!isDirectConversationSessionKey(params.sessionKey)) {
    return null;
  }
  const entry =
    params.sessionEntry ??
    readAcpSessionEntry({ cfg: params.cfg, sessionKey: params.sessionKey })?.entry;
  const switchedTo = normalizeText(entry?.providerOverride);
  if (!switchedTo) {
    return null;
  }
  const backend = switchedTo.toLowerCase();
  return getAcpRuntimeBackend(backend) ? { kind: "switched", backend } : null;
}

/** Whether a conversation with one interlocutor runs on a vendor's agent. */
export function isAcpConversation(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  sessionEntry?: SessionEntry;
}): boolean {
  return resolveAcpConversation(params) !== null;
}

/**
 * Starts the ACP session of a conversation that runs on a vendor's agent — switched to it — and
 * returns what the manager resolves afterwards (ready once it started). A conversation that
 * already has its session is left as it resolves. A conversation of the embedded loop's resolves
 * `none`, which the caller answers the way it would have without ACP, unless the caller names the
 * backend: a switch names it, and then the session starts there whatever the conversation ran on
 * before. A session that cannot start throws the manager's error, which says why (no backend, a
 * sign-in needed…).
 */
export async function startConversationAcpSession(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  manager: AcpSessionManagerLike;
  /** The conversation's entry in the session store; read from the store when left out. */
  sessionEntry?: SessionEntry;
  /** The backend a switch names: the session starts on it, whatever the conversation ran on. */
  backendId?: string;
  /** For a session that replaces one a reset closed: the model the conversation was switched to. */
  runtimeOptions?: Partial<AcpSessionRuntimeOptions>;
}): Promise<AcpSessionResolution> {
  const { cfg, sessionKey } = params;
  const none: AcpSessionResolution = { kind: "none", sessionKey };
  const namedBackend = normalizeText(params.backendId);
  const dispatchPolicyError = resolveAcpDispatchPolicyError(cfg);
  if (dispatchPolicyError) {
    if (namedBackend) {
      throw dispatchPolicyError;
    }
    return none;
  }
  if (!isDirectConversationSessionKey(sessionKey)) {
    return none;
  }
  const sessionEntry = params.sessionEntry ?? readAcpSessionEntry({ cfg, sessionKey })?.entry;
  const conversation = resolveAcpConversation({
    cfg,
    sessionKey,
    ...(sessionEntry ? { sessionEntry } : {}),
  });
  if (!conversation && !namedBackend) {
    return none;
  }
  const agentId = resolveAgentIdFromSessionKey(sessionKey);
  // A conversation that already has its session is left as it resolves.
  const current = params.manager.resolveSession({ cfg, sessionKey });
  if (current.kind !== "none") {
    return current;
  }
  const policyError = resolveAcpAgentPolicyError(cfg, agentId);
  if (policyError) {
    throw policyError;
  }
  // The bot's workspace, as for any conversation of its; a runtime cwd its config names is a
  // binding's default, not this session's.
  const workspaceDir = resolveAgentWorkspaceDir(cfg, agentId);
  const runtimeOptions = { ...params.runtimeOptions };
  // A switched conversation starts on the model it was switched to — after a restart too, before
  // any command names it again, whoever starts the session (the dispatch, the picker's reading).
  // A model named for another backend is not this conversation's choice on this one.
  const backendId = namedBackend || conversation?.backend;
  if (!normalizeText(runtimeOptions.model) && conversation && backendId === conversation.backend) {
    const model = normalizeText(sessionEntry?.modelOverride);
    if (model) {
      runtimeOptions.model = model;
    }
  }
  await params.manager.initializeSession({
    cfg,
    sessionKey,
    agent: agentId,
    mode: "persistent",
    cwd: workspaceDir,
    backendId,
    // Who the assistant is goes with the session as it starts (session-identity.ts). A text
    // that cannot be read must not keep the conversation from starting.
    systemPromptAppend: await resolveSessionIdentityAppend({ cfg, agentId, workspaceDir }),
    ...(Object.keys(runtimeOptions).length > 0 ? { runtimeOptions } : {}),
  });
  return params.manager.resolveSession({ cfg, sessionKey });
}

async function resolveSessionIdentityAppend(params: {
  cfg: KaijiBotConfig;
  agentId: string;
  workspaceDir: string;
}): Promise<string | undefined> {
  try {
    return await buildAcpSessionIdentityPrompt(params);
  } catch (error) {
    logVerbose(`acp session identity could not be read for ${params.agentId}: ${String(error)}`);
    return undefined;
  }
}

type AcpSessionManagerLike = Pick<
  import("./manager.js").AcpSessionManager,
  "initializeSession" | "resolveSession"
>;

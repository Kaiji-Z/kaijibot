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
 * A bot configured with `agents.list[].runtime.type = "acp"` answers its own conversations on
 * ACP: the first message of a conversation starts the session, with no `/acp spawn` before it.
 * The binding rules read the same setting (`acp-configured-binding-consumer.ts`) for a channel
 * binding; this is the reading for a conversation that belongs to the bot itself.
 */

export type AgentAcpRuntimeDefault = {
  backend?: string;
  cwd?: string;
};

/** The ACP runtime an agent is configured with; null when the agent runs the embedded loop. */
export function resolveAgentAcpRuntimeDefault(
  cfg: KaijiBotConfig,
  agentId: string,
): AgentAcpRuntimeDefault | null {
  const agent = cfg.agents?.list?.find(
    (entry) => entry.id?.trim().toLowerCase() === agentId.trim().toLowerCase(),
  );
  if (!agent || agent.runtime?.type !== "acp") {
    return null;
  }
  const backend = normalizeText(agent.runtime.acp?.backend);
  const cwd = normalizeText(agent.runtime.acp?.cwd);
  return {
    ...(backend ? { backend } : {}),
    ...(cwd ? { cwd } : {}),
  };
}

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

/**
 * The conversation the dispatch answers on ACP for the bot itself: a conversation with one
 * interlocutor, of a bot configured for ACP, under a policy that lets it dispatch. Every turn of
 * such a conversation is the vendor agent's — and KaijiBot's own commands in it are not prompts.
 */
export function isAcpConfiguredAgentConversation(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
}): boolean {
  return resolveAcpConversation(params)?.kind === "configured";
}

/** How a conversation comes to run on a vendor's agent: its bot is configured for it, or it was switched to it. */
export type AcpConversation =
  | { kind: "configured"; backend?: string }
  | { kind: "switched"; backend: string };

/**
 * Where the turns of a conversation with one interlocutor run, as the dispatch reads it: on a
 * vendor's agent when the conversation was switched to one (`/model <vendor>/<model>`, kept with
 * the conversation in the session store as the embedded `/model` keeps a choice) or when its bot
 * is configured for it; otherwise — null — the embedded loop's, as it always was.
 *
 * The conversation's own choice stands over its bot's: an ACP bot's conversation switched to a
 * model of KaijiBot's own runs the embedded loop, and a bot with a model of its own answers a
 * conversation switched to a vendor's agent there. A group, a job and a spawned session are no
 * conversation to switch; a policy that forbids dispatch ends the question.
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
  if (switchedTo) {
    const backend = switchedTo.toLowerCase();
    return getAcpRuntimeBackend(backend) ? { kind: "switched", backend } : null;
  }
  const runtimeDefault = resolveAgentAcpRuntimeDefault(
    params.cfg,
    resolveAgentIdFromSessionKey(params.sessionKey),
  );
  if (!runtimeDefault) {
    return null;
  }
  return {
    kind: "configured",
    ...(runtimeDefault.backend ? { backend: runtimeDefault.backend } : {}),
  };
}

/** Whether a conversation with one interlocutor runs on a vendor's agent — configured or switched. */
export function isAcpConversation(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  sessionEntry?: SessionEntry;
}): boolean {
  return resolveAcpConversation(params) !== null;
}

/**
 * Starts the ACP session of a conversation when its bot is configured for ACP, and returns what
 * the manager resolves afterwards (ready once it started). A conversation that already has its
 * session, or that is not an ACP bot's own, resolves as it would have — `none` for the latter,
 * which the caller then answer the way it would have without ACP. A session that cannot start
 * throws the manager's error, which says why (no backend, a sign-in needed…).
 */
export async function startAcpSessionForConfiguredAgent(params: {
  cfg: KaijiBotConfig;
  sessionKey: string;
  manager: AcpSessionManagerLike;
  /** For a session that replaces one a reset closed: the model the conversation was switched to. */
  runtimeOptions?: Partial<AcpSessionRuntimeOptions>;
}): Promise<AcpSessionResolution> {
  const { cfg, sessionKey } = params;
  const none: AcpSessionResolution = { kind: "none", sessionKey };
  if (!isAcpConfiguredAgentConversation({ cfg, sessionKey })) {
    return none;
  }
  return startConversationAcpSession({
    cfg,
    sessionKey,
    manager: params.manager,
    ...(params.runtimeOptions ? { runtimeOptions: params.runtimeOptions } : {}),
  });
}

/**
 * Starts the ACP session of a conversation that runs on a vendor's agent — configured for it, or
 * switched to it — and returns what the manager resolves afterwards (ready once it started). A
 * conversation that already has its session is left as it resolves. A conversation of the
 * embedded loop's resolves `none`, which the caller answers the way it would have without ACP,
 * unless the caller names the backend: a switch names it, and then the session starts there
 * whatever the conversation ran on before. A session that cannot start throws the manager's
 * error, which says why (no backend, a sign-in needed…).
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
  const conversation = resolveAcpConversation({
    cfg,
    sessionKey,
    ...(params.sessionEntry ? { sessionEntry: params.sessionEntry } : {}),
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
  const runtimeDefault = resolveAgentAcpRuntimeDefault(cfg, agentId);
  const workspaceDir = runtimeDefault?.cwd ?? resolveAgentWorkspaceDir(cfg, agentId);
  const runtimeOptions = { ...params.runtimeOptions };
  // A switched conversation starts on the model it was switched to — after a restart too, before
  // any command names it again.
  if (
    !normalizeText(runtimeOptions.model) &&
    conversation?.kind === "switched" &&
    params.sessionEntry
  ) {
    const model = normalizeText(params.sessionEntry.modelOverride);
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
    backendId:
      namedBackend ||
      (conversation?.kind === "switched" ? conversation.backend : conversation?.backend) ||
      cfg.acp?.backend,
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

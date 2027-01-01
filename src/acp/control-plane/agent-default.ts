import { resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import type { KaijiBotConfig } from "../../config/config.js";
import type { AcpSessionRuntimeOptions } from "../../config/sessions/types.js";
import { logVerbose } from "../../globals.js";
import { resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import { normalizeText } from "../normalize-text.js";
import { resolveAcpAgentPolicyError, resolveAcpDispatchPolicyError } from "../policy.js";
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
  if (resolveAcpDispatchPolicyError(params.cfg)) {
    return false;
  }
  if (!isDirectConversationSessionKey(params.sessionKey)) {
    return false;
  }
  return (
    resolveAgentAcpRuntimeDefault(params.cfg, resolveAgentIdFromSessionKey(params.sessionKey)) !==
    null
  );
}

/**
 * Starts the ACP session of a conversation when its bot is configured for ACP, and returns what
 * the manager resolves afterwards (ready once it started). A conversation that already has its
 * session, or that is not an ACP bot's own, resolves as it would have — `none` for the latter,
 * which the caller then answers the way it would have without ACP. A session that cannot start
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
  const agentId = resolveAgentIdFromSessionKey(sessionKey);
  const runtimeDefault = resolveAgentAcpRuntimeDefault(cfg, agentId);
  if (!runtimeDefault) {
    return none;
  }
  // A conversation that already has its session is left as it resolves.
  const current = params.manager.resolveSession({ cfg, sessionKey });
  if (current.kind !== "none") {
    return current;
  }
  const policyError = resolveAcpAgentPolicyError(cfg, agentId);
  if (policyError) {
    throw policyError;
  }
  const workspaceDir = runtimeDefault.cwd ?? resolveAgentWorkspaceDir(cfg, agentId);
  await params.manager.initializeSession({
    cfg,
    sessionKey,
    agent: agentId,
    mode: "persistent",
    cwd: workspaceDir,
    backendId: runtimeDefault.backend ?? cfg.acp?.backend,
    // Who the assistant is goes with the session as it starts (session-identity.ts). A text
    // that cannot be read must not keep the conversation from starting.
    systemPromptAppend: await resolveSessionIdentityAppend({ cfg, agentId, workspaceDir }),
    ...(params.runtimeOptions && Object.keys(params.runtimeOptions).length > 0
      ? { runtimeOptions: params.runtimeOptions }
      : {}),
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

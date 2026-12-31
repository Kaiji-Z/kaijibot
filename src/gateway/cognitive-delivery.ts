import { OPERATOR_USER_ID, stripCognitiveThreadScope } from "../cognitive/identity.js";
import type { KaijiBotConfig } from "../config/config.js";
import { resolveStorePath } from "../config/sessions/paths.js";
import { loadSessionStore } from "../config/sessions/store-load.js";
import { isCronSessionKey, isSubagentSessionKey } from "../sessions/session-key-utils.js";

export type CognitiveDeliveryTarget = {
  sessionKey: string;
  channel: string;
  to: string;
  accountId?: string;
};

export function findSessionKeyForUserId(
  cfg: KaijiBotConfig | undefined,
  userId: string,
  agentId: string = "main",
): string | undefined {
  if (!cfg) {
    return undefined;
  }

  const storePath = resolveStorePath(cfg.session?.store, { agentId });
  const store = loadSessionStore(storePath);
  const lowerUserId = userId.toLowerCase();

  // U5 (.goal/SPEC-needs-you-activity.md §3): a named Control UI user's main conversation is
  // `agent:<bot>:ui:<id>` (U2/U3). It ends with the user id, but so does a dashboard session
  // the same user opened (`agent:<bot>:dashboard:<uuid>:sender:<id>`, which sorts first), and
  // for an id that is "main" so does the operator's legacy `agent:<bot>:main` — which the
  // direct key below would also match. Prefer the user's own main conversation, as the
  // operator's `:main` fallback below prefers theirs.
  if (lowerUserId !== OPERATOR_USER_ID) {
    const uiKey = `agent:${agentId}:ui:${lowerUserId}`;
    if (store[uiKey] && !isSubagentSessionKey(uiKey) && !isCronSessionKey(uiKey)) {
      return uiKey;
    }
  }

  const directKey = `agent:${agentId}:${userId}`;
  if (store[directKey] && !isSubagentSessionKey(directKey) && !isCronSessionKey(directKey)) {
    return directKey;
  }

  for (const key of Object.keys(store)) {
    if (isSubagentSessionKey(key) || isCronSessionKey(key)) {
      continue;
    }
    if (key.toLowerCase().endsWith(`:${lowerUserId}`)) {
      return key;
    }
  }

  // A topic or thread session is keyed by the thread id. It still belongs to the person the
  // surrounding conversation names, so match on that part when no key ends with the id.
  for (const key of Object.keys(store)) {
    if (isSubagentSessionKey(key) || isCronSessionKey(key)) {
      continue;
    }
    if (stripCognitiveThreadScope(key).toLowerCase().endsWith(`:${lowerUserId}`)) {
      return key;
    }
  }

  if (lowerUserId === OPERATOR_USER_ID) {
    for (const key of Object.keys(store)) {
      if (isSubagentSessionKey(key) || isCronSessionKey(key)) {
        continue;
      }
      if (key.toLowerCase().endsWith(":main")) {
        return key;
      }
    }
  }

  return undefined;
}

/**
 * Resolve the full delivery target for a cognitive insight: session key,
 * channel, and recipient address. Returns undefined if no routable session
 * exists or if the session has no channel binding (e.g. lastChannel missing).
 */
export function resolveCognitiveDeliveryTarget(
  cfg: KaijiBotConfig | undefined,
  userId: string,
  agentId: string = "main",
): CognitiveDeliveryTarget | undefined {
  if (!cfg) {
    return undefined;
  }

  const storePath = resolveStorePath(cfg.session?.store, { agentId });
  const store = loadSessionStore(storePath);

  const sessionKey = findSessionKeyForUserId(cfg, userId, agentId);
  if (!sessionKey) {
    return undefined;
  }

  const entry = store[sessionKey];
  if (!entry) {
    return undefined;
  }

  const channel = entry.lastChannel;
  const to = entry.lastTo;
  if (!channel || channel === "none" || !to) {
    return undefined;
  }

  return {
    sessionKey,
    channel,
    to,
    accountId: entry.lastAccountId ?? undefined,
  };
}

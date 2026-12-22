import type { Bot } from "../domain/types.ts";
import { asObject } from "../gateway/frames.ts";

// Thin wrappers over the gateway methods (spec 9.7). A wrapper resolves to the reply's payload or
// rejects with the gateway error — no retry, no cache: TanStack Query (stage 2) will own that.

export type GatewayRequest = <T = unknown>(method: string, params?: unknown) => Promise<T>;

export type AgentsListPayload = {
  defaultId?: string;
  mainKey?: string;
  scope?: string;
  agents?: Record<string, unknown>[];
};

/** The gateway's agents.list row carries `identity` (session-utils.ts listAgentsForGateway);
 *  `name` is the config's entry name, `displayName` the older surface. */
type AgentIdentity = { name?: unknown; emoji?: unknown; avatarUrl?: unknown; avatar?: unknown };

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value) {
      return value;
    }
  }
  return undefined;
}

/** `agents.list` → the Bot list plus the default id. */
export async function fetchAgents(
  request: GatewayRequest,
): Promise<{ bots: Bot[]; defaultId: string | null }> {
  const payload = ((await request<AgentsListPayload>("agents.list")) ?? {}) as AgentsListPayload;
  const agents = Array.isArray(payload.agents) ? payload.agents : [];
  const defaultId = payload.defaultId ?? payload.mainKey ?? null;
  const bots: Bot[] = [];
  for (const raw of agents) {
    const agent = asObject(raw);
    if (!agent || typeof agent.id !== "string" || !agent.id) {
      continue;
    }
    const identity = asObject(agent.identity) as AgentIdentity | null;
    const name = firstString(identity?.name, agent.name, agent.displayName) ?? agent.id;
    const model = asObject(agent.model);
    bots.push({
      id: agent.id,
      name,
      emoji: firstString(identity?.emoji, agent.emoji),
      avatarUrl: firstString(identity?.avatarUrl, identity?.avatar, agent.avatarUrl),
      workspace: typeof agent.workspace === "string" ? agent.workspace : undefined,
      model:
        model && (typeof model.primary === "string" || Array.isArray(model.fallbacks))
          ? {
              primary: typeof model.primary === "string" ? model.primary : undefined,
              fallbacks: Array.isArray(model.fallbacks)
                ? model.fallbacks.filter((f): f is string => typeof f === "string")
                : undefined,
            }
          : undefined,
      isDefault: agent.id === defaultId,
    });
  }
  return { bots, defaultId };
}

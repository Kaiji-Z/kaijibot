import { asObject } from "../gateway/frames.ts";
import type { GatewayRequest } from "./attention.ts";

// The gateway health summary (§5.9 overview). The gateway's `health` returns the full
// HealthSummary; the view keeps the fields the section renders, with the channel map flattened
// in the gateway's own channel order.

export type ChannelHealthView = {
  id: string;
  label: string;
  state: string;
  detail?: string;
};

export type AgentHealthView = {
  agentId: string;
  name?: string;
  isDefault: boolean;
  heartbeatSeconds?: number;
  sessionCount: number;
};

export type HealthSummaryView = {
  ts: number;
  durationMs: number;
  defaultAgentId: string;
  channels: ChannelHealthView[];
  agents: AgentHealthView[];
  sessionCount: number;
};

export function mapHealthSummary(raw: unknown): HealthSummaryView | null {
  const health = asObject(raw);
  if (!health || typeof health.ts !== "number") {
    return null;
  }
  const channelsById = asObject(health.channels) ?? {};
  const order = Array.isArray(health.channelOrder) ? health.channelOrder : [];
  const labels = asObject(health.channelLabels) ?? {};
  const channels: ChannelHealthView[] = [];
  for (const id of order) {
    if (typeof id !== "string") {
      continue;
    }
    const channel = asObject(channelsById[id]) ?? {};
    channels.push({
      id,
      label: typeof labels[id] === "string" ? (labels[id] as string) : id,
      state: typeof channel.state === "string" ? channel.state : "unknown",
      ...(typeof channel.detail === "string" ? { detail: channel.detail } : {}),
    });
  }
  const agentsRaw = Array.isArray(health.agents) ? health.agents : [];
  const agents: AgentHealthView[] = [];
  for (const entry of agentsRaw) {
    const agent = asObject(entry);
    if (!agent || typeof agent.agentId !== "string") {
      continue;
    }
    const sessions = asObject(agent.sessions) ?? {};
    agents.push({
      agentId: agent.agentId,
      ...(typeof agent.name === "string" ? { name: agent.name } : {}),
      isDefault: agent.isDefault === true,
      ...(typeof agent.heartbeat === "object" && asObject(agent.heartbeat)?.seconds !== undefined
        ? { heartbeatSeconds: Number(asObject(agent.heartbeat)?.seconds) }
        : {}),
      sessionCount: typeof sessions.count === "number" ? sessions.count : 0,
    });
  }
  const sessions = asObject(health.sessions) ?? {};
  return {
    ts: health.ts,
    durationMs: typeof health.durationMs === "number" ? health.durationMs : 0,
    defaultAgentId: typeof health.defaultAgentId === "string" ? health.defaultAgentId : "",
    channels,
    agents,
    sessionCount: typeof sessions.count === "number" ? sessions.count : 0,
  };
}

/** `health` — the overview's data (§5.9). */
export async function fetchHealthSummary(
  request: GatewayRequest,
): Promise<HealthSummaryView | null> {
  const payload = await request("health", {});
  return mapHealthSummary(payload);
}

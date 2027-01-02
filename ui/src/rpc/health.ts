import { asObject } from "../gateway/frames.ts";
import type { GatewayRequest } from "./attention.ts";

// The gateway health summary (§5.9 overview). The gateway's `health` returns the full
// HealthSummary; the view keeps the fields the section renders, with the channel map flattened
// in the gateway's own channel order.

/**
 * How a channel stands, read off what the gateway's health map carries for it (`configured`,
 * `running`, a `probe`, a `lastError` — never a state word):
 * - `unconfigured`: not set up.
 * - `running`: its instance is up.
 * - `stopped`: set up, not running, nothing said against it.
 * - `error`: not running, and a probe or its last error says why (`detail`).
 * - `unknown`: the row says nothing.
 */
export type ChannelHealthState = "unconfigured" | "running" | "stopped" | "error" | "unknown";

export type ChannelHealthView = {
  id: string;
  label: string;
  state: ChannelHealthState;
  /** Why a channel is not running: the first line of its probe's error or its last error. */
  detail?: string;
};

/** The first line of an error, cut to 120 characters. */
function firstLine(text: unknown): string | undefined {
  return typeof text === "string" && text.trim()
    ? text.trim().split("\n")[0].slice(0, 120)
    : undefined;
}

function channelState(channel: Record<string, unknown>): {
  state: ChannelHealthState;
  detail?: string;
} {
  const detail = firstLine(asObject(channel.probe)?.error) ?? firstLine(channel.lastError);
  if (channel.configured === false) {
    return { state: "unconfigured" };
  }
  if (channel.running === true) {
    return { state: "running" };
  }
  if (channel.configured === true || channel.running === false) {
    return detail ? { state: "error", detail } : { state: "stopped" };
  }
  // An older gateway's state word.
  const legacy = typeof channel.state === "string" ? channel.state : "";
  if (/^(connected|running|ok)$/i.test(legacy)) {
    return { state: "running" };
  }
  if (/^(stopped|disconnected|disabled|offline)$/i.test(legacy)) {
    return { state: "stopped" };
  }
  if (/^(error|failed|unauthorized)$/i.test(legacy)) {
    return { state: "error", detail: legacy };
  }
  return { state: "unknown" };
}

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
    const { state, detail } = channelState(channel);
    channels.push({
      id,
      label: typeof labels[id] === "string" ? (labels[id] as string) : id,
      state,
      ...(detail ? { detail } : {}),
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

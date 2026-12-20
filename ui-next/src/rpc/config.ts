import type { GatewayRequest } from "./agents.ts";

// The config-snapshot RPCs the coordination switches use (§7.7: the same config.set /
// config.apply path the old UI has, as a merge patch). config.get answers the redacted
// snapshot — `resolved` is the on-disk shape BEFORE runtime defaults, which is exactly what a
// patch writes against; `hash` is the baseHash every write must echo back.

export type ConfigSnapshot = {
  hash?: string;
  exists?: boolean;
  valid?: boolean;
  /** The on-disk config after $include/ENV resolution, before runtime defaults. */
  resolved?: Record<string, unknown>;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export async function fetchConfigSnapshot(request: GatewayRequest): Promise<ConfigSnapshot> {
  const payload = (await request("config.get", {})) as ConfigSnapshot;
  return {
    hash: typeof payload?.hash === "string" ? payload.hash : undefined,
    exists: payload?.exists === true,
    valid: payload?.valid !== false,
    resolved: asRecord(payload?.resolved),
  };
}

/** `config.patch` — a JSON merge patch against the snapshot (the gateway validates + reloads). */
export function patchConfig(
  request: GatewayRequest,
  params: { raw: Record<string, unknown>; baseHash: string },
): Promise<unknown> {
  return request("config.patch", { raw: JSON.stringify(params.raw), baseHash: params.baseHash });
}

/** Reads the two §7.7 switch states out of the snapshot's `resolved` config. */
export function coordinationSwitchesOf(snapshot: ConfigSnapshot): {
  crossBotSpawn: boolean;
  crossBotSend: boolean;
} {
  const agents = asRecord(snapshot.resolved?.agents);
  const defaults = asRecord(agents.defaults);
  const subagents = asRecord(defaults.subagents);
  const allowAgents = Array.isArray(subagents.allowAgents) ? subagents.allowAgents : [];
  const tools = asRecord(snapshot.resolved?.tools);
  const agentToAgent = asRecord(tools.agentToAgent);
  return {
    crossBotSpawn: allowAgents.some((value) => String(value).trim() === "*"),
    crossBotSend: agentToAgent.enabled === true,
  };
}

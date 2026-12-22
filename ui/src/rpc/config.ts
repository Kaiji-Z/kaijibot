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

/** Reads the two §7.7 switch states out of the snapshot's `resolved` config. Any non-empty
 *  `allowAgents` list means the capability is at least partially on (the gateway spawns to
 *  every LISTED id, subagent-spawn.ts) — a `["writer"]` list must not display as off. */
export function coordinationSwitchesOf(snapshot: ConfigSnapshot): {
  crossBotSpawn: boolean;
  crossBotSend: boolean;
  /** The configured lists; the switch's write replaces a specific list (the confirm says so). */
  spawnList: string[];
  sendList: string[];
} {
  const agents = asRecord(snapshot.resolved?.agents);
  const defaults = asRecord(agents.defaults);
  const subagents = asRecord(defaults.subagents);
  const allowAgents = Array.isArray(subagents.allowAgents) ? subagents.allowAgents : [];
  const tools = asRecord(snapshot.resolved?.tools);
  const agentToAgent = asRecord(tools.agentToAgent);
  const toList = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  return {
    crossBotSpawn: allowAgents.length > 0,
    crossBotSend: agentToAgent.enabled === true,
    spawnList: toList(subagents.allowAgents),
    sendList: toList(agentToAgent.allow),
  };
}

// ── Config FORM (T5.5) — the same RPCs the old settings tab used (config.get full payload,
// config.schema, config.set, config.apply, update.run). ────────────────────────────────────

export type ConfigIssue = { path: string; message: string };

export type ConfigFormSnapshot = {
  path?: string | null;
  exists: boolean;
  /** Raw on-disk file text (JSON5), when the gateway returns it. */
  raw: string | null;
  hash?: string;
  /** The parsed config object the form edits. */
  config: Record<string, unknown>;
  valid: boolean | null;
  issues: ConfigIssue[];
};

export async function fetchConfigFormSnapshot(
  request: GatewayRequest,
): Promise<ConfigFormSnapshot> {
  const payload = asRecord(await request("config.get", {}));
  return {
    path: typeof payload.path === "string" ? payload.path : null,
    exists: payload.exists === true,
    raw: typeof payload.raw === "string" ? payload.raw : null,
    hash: typeof payload.hash === "string" ? payload.hash : undefined,
    // `resolved` is the file as its author wrote it — includes and ${ENV} substituted, runtime
    // defaults NOT filled in. `config` is the runtime-shaped one; shown in the form it made
    // defaults and resolved env values look like things the user had set (review 2026-12-23).
    config: asRecord(payload.resolved ?? payload.config ?? payload.parsed),
    valid: typeof payload.valid === "boolean" ? payload.valid : null,
    issues: Array.isArray(payload.issues)
      ? payload.issues
          .map((issue) => asRecord(issue))
          .filter((issue) => typeof issue.path === "string" && typeof issue.message === "string")
          .map((issue) => ({ path: issue.path as string, message: issue.message as string }))
      : [],
  };
}

export type ConfigSchemaResponse = {
  schema: unknown;
  uiHints: Record<string, unknown>;
  version?: string;
};

export async function fetchConfigSchema(request: GatewayRequest): Promise<ConfigSchemaResponse> {
  const payload = asRecord(await request("config.schema", {}));
  return {
    schema: payload.schema ?? null,
    uiHints: asRecord(payload.uiHints),
    version: typeof payload.version === "string" ? payload.version : undefined,
  };
}

/** What `config.set` / `config.apply` answer when the write is of a kind that restarts the
 *  gateway: `restart` names the restart it scheduled. A write of any other kind answers without
 *  it (src/gateway/server-methods/config.ts) — then `restart` is null. */
export type ConfigWriteResult = { restart: { delayMs?: number; reason?: string } | null };

function writeResultOf(value: unknown): ConfigWriteResult {
  const restart = asRecord(value)?.restart;
  return {
    restart:
      restart && typeof restart === "object" ? (restart as ConfigWriteResult["restart"]) : null,
  };
}

/** config.set — write the raw config text (JSON5) under the baseHash guard. */
export function setConfigRaw(
  request: GatewayRequest,
  params: { raw: string; baseHash: string },
): Promise<ConfigWriteResult> {
  return request("config.set", params).then(writeResultOf);
}

/** config.apply — write AND deliver the config to a session (restart sentinel flow). */
export function applyConfigRaw(
  request: GatewayRequest,
  params: { raw: string; baseHash: string; sessionKey?: string },
): Promise<ConfigWriteResult> {
  return request("config.apply", params).then(writeResultOf);
}

/** update.run — the gateway's own update flow (build + install + restart handoff). */
export function runGatewayUpdate(
  request: GatewayRequest,
  params: { sessionKey?: string } = {},
): Promise<unknown> {
  return request("update.run", params);
}

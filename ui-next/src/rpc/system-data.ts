import type { GatewayRequest } from "./agents.ts";
import { patchConfig, fetchConfigSnapshot } from "./config.ts";

// The 系统 › 机器人 / 模型 / 用量 / 任务 / 技能 data layer (T5.2). One module so the five
// sections share the exact RPC shapes the old UI used (verified against the old controllers on
// 2026-12-20): agents.list, agent.identity.get, agents.files.*, tools.catalog {includePlugins},
// tools.effective {agentId, sessionKey}, models.list {fullCatalog}, auth.listProviderStatus,
// usage.cost {days}, sessions.usage {limit}, usage.status, tasks.list {includeFinished},
// tasks.get {taskId, userId}, skills.status/search/install/update, agents.create/update/delete.
// Config writes go through the read-modify-write patch helper (the config's agents.list is an
// ARRAY — a small merge patch would replace sibling entries, so the whole resolved config is
// written back under the baseHash guard, like the old form save did).

export type AgentEntry = {
  id: string;
  name?: string;
  model?: unknown;
  workspace?: string;
};

export type AgentsListResult = {
  agents: AgentEntry[];
  defaultId?: string | null;
};

export type AgentIdentity = {
  name?: string;
  emoji?: string;
  avatar?: string;
} | null;

export type AgentFileEntry = { name: string; path: string; missing?: boolean };

export type AgentFilesList = {
  agentId: string;
  workspace: string;
  files: AgentFileEntry[];
};

export type ToolCatalogTool = {
  id: string;
  label: string;
  description: string;
  source?: string;
  pluginId?: string;
  optional?: boolean;
  defaultProfiles?: string[];
};

export type ToolCatalogGroup = {
  id: string;
  label: string;
  source?: string;
  pluginId?: string;
  tools: ToolCatalogTool[];
};

export type ToolCatalog = {
  profiles?: Array<{ id: string; label: string }>;
  groups?: ToolCatalogGroup[];
};

export type EffectiveTools = {
  groups?: Array<{
    label: string;
    tools: Array<{ label: string; description: string; source?: string; pluginId?: string }>;
  }>;
};

export type ModelCatalogEntry = {
  provider?: string;
  id: string;
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
};

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;

// ── Agents ──────────────────────────────────────────────────────────────────

export async function fetchAgentsList(request: GatewayRequest): Promise<AgentsListResult> {
  const res = asRecord(await request("agents.list", {}));
  const list = Array.isArray(res?.agents) ? (res.agents as AgentEntry[]) : [];
  return { agents: list, defaultId: (res?.defaultId as string | null | undefined) ?? null };
}

export async function fetchAgentIdentity(
  request: GatewayRequest,
  agentId: string,
): Promise<AgentIdentity> {
  const res = asRecord(await request("agent.identity.get", { agentId }));
  if (!res) {
    return null;
  }
  return {
    name: typeof res.name === "string" ? res.name : undefined,
    emoji: typeof res.emoji === "string" ? res.emoji : undefined,
    avatar: typeof res.avatar === "string" ? res.avatar : undefined,
  };
}

export async function fetchAgentFilesList(
  request: GatewayRequest,
  agentId: string,
): Promise<AgentFilesList | null> {
  const res = asRecord(await request("agents.files.list", { agentId }));
  if (!res) {
    return null;
  }
  return {
    agentId: String(res.agentId ?? agentId),
    workspace: typeof res.workspace === "string" ? res.workspace : "",
    files: Array.isArray(res.files) ? (res.files as AgentFileEntry[]) : [],
  };
}

export async function fetchAgentFile(
  request: GatewayRequest,
  agentId: string,
  name: string,
): Promise<string | null> {
  const res = asRecord(await request("agents.files.get", { agentId, name }));
  const file = asRecord(res?.file);
  return typeof file?.content === "string" ? file.content : null;
}

export async function saveAgentFile(
  request: GatewayRequest,
  agentId: string,
  name: string,
  content: string,
): Promise<void> {
  await request("agents.files.set", { agentId, name, content });
}

export function createAgent(
  request: GatewayRequest,
  params: { name: string; workspace?: string; emoji?: string; avatar?: string },
): Promise<unknown> {
  return request("agents.create", params);
}

export function updateAgent(
  request: GatewayRequest,
  params: { agentId: string; name?: string; workspace?: string; model?: string; avatar?: string },
): Promise<unknown> {
  return request("agents.update", params);
}

export function deleteAgent(
  request: GatewayRequest,
  agentId: string,
  deleteFiles: boolean,
): Promise<unknown> {
  return request("agents.delete", { agentId, deleteFiles });
}

// ── Tools ───────────────────────────────────────────────────────────────────

export async function fetchToolsCatalog(
  request: GatewayRequest,
  agentId: string,
): Promise<ToolCatalog> {
  const res = asRecord(await request("tools.catalog", { agentId, includePlugins: true }));
  if (!res) {
    return {};
  }
  return {
    profiles: Array.isArray(res.profiles)
      ? (res.profiles as Array<{ id: string; label: string }>)
      : undefined,
    groups: Array.isArray(res.groups) ? (res.groups as ToolCatalogGroup[]) : undefined,
  };
}

export async function fetchToolsEffective(
  request: GatewayRequest,
  agentId: string,
  sessionKey: string,
): Promise<EffectiveTools | null> {
  const res = asRecord(await request("tools.effective", { agentId, sessionKey }));
  return res ? (res as EffectiveTools) : null;
}

// ── Models ──────────────────────────────────────────────────────────────────

export async function fetchModelsCatalog(
  request: GatewayRequest,
  fullCatalog = false,
): Promise<ModelCatalogEntry[]> {
  const res = asRecord(await request("models.list", { fullCatalog }));
  return Array.isArray(res?.models) ? (res.models as ModelCatalogEntry[]) : [];
}

export async function fetchConfiguredProviders(request: GatewayRequest): Promise<string[]> {
  const res = asRecord(await request("auth.listProviderStatus", {}));
  return Array.isArray(res?.providers) ? (res.providers as string[]) : [];
}

// ── Usage ───────────────────────────────────────────────────────────────────

export type UsageDashboard = {
  cost: {
    days?: number;
    updatedAt?: number;
    daily?: Array<{ date: string; totalCost: number; totalTokens: number }>;
    totals?: { totalCost?: number; totalTokens?: number };
  } | null;
  sessions: {
    aggregates?: {
      messages?: { total?: number; user?: number; assistant?: number };
      tools?: { totalCalls?: number; uniqueTools?: number };
      byModel?: Array<{
        model?: string;
        provider?: string;
        count?: number;
        totals?: { totalTokens?: number; totalCost?: number };
      }>;
    };
  } | null;
  providerStatus: {
    providers?: Array<{
      provider: string;
      displayName?: string;
      windows?: Array<{ label: string; usedPercent: number }>;
    }>;
  } | null;
  failed: number;
};

export async function fetchUsageDashboard(request: GatewayRequest): Promise<UsageDashboard> {
  const [cost, sessions, status] = await Promise.all([
    request("usage.cost", { days: 30 }).catch(() => null),
    request("sessions.usage", { limit: 50 }).catch(() => null),
    request("usage.status", {}).catch(() => null),
  ]);
  const failed = [cost, sessions, status].filter((entry) => entry === null).length;
  return {
    cost: asRecord(cost) as UsageDashboard["cost"],
    sessions: asRecord(sessions) as UsageDashboard["sessions"],
    providerStatus: asRecord(status) as UsageDashboard["providerStatus"],
    failed,
  };
}

// ── Tasks ───────────────────────────────────────────────────────────────────

export type TaskSnapshot = {
  id: string;
  agentId: string;
  userId: string;
  goal: string;
  status: string;
  usedSteps: number;
  maxSteps: number;
  updatedAt: number;
  parentTaskId?: string;
};

export type TaskDetail = TaskSnapshot & {
  budget?: { usedSteps?: number; maxSteps?: number };
  origin?: string;
  steps?: Array<{
    index: number;
    startedAt: number;
    summary: string;
    status: string;
    error?: string;
  }>;
  result?: string;
  subtaskResults?: Array<{
    taskId: string;
    agentId: string;
    goal: string;
    status: string;
    result?: string;
  }>;
};

export async function fetchTasksList(
  request: GatewayRequest,
  includeFinished: boolean,
): Promise<TaskSnapshot[]> {
  const res = asRecord(await request("tasks.list", { includeFinished }));
  return Array.isArray(res?.tasks) ? (res.tasks as TaskSnapshot[]) : [];
}

export async function fetchTaskDetail(
  request: GatewayRequest,
  taskId: string,
  userId: string,
): Promise<TaskDetail | null> {
  const res = asRecord(await request("tasks.get", { taskId, userId }));
  return res?.task ? (res.task as TaskDetail) : null;
}

// ── Skills ──────────────────────────────────────────────────────────────────

export type SkillEntry = {
  name: string;
  description?: string;
  emoji?: string;
  source?: string;
  eligible?: boolean;
  missing?: string[];
  reasons?: string[];
  bundled?: boolean;
};

export type ClawHubSkillResult = {
  slug: string;
  displayName?: string;
  summary?: string;
  version?: string;
  score?: number;
};

export async function fetchSkillsStatus(request: GatewayRequest): Promise<SkillEntry[]> {
  const res = asRecord(await request("skills.status", {}));
  return Array.isArray(res?.skills) ? (res.skills as SkillEntry[]) : [];
}

export async function searchSkills(
  request: GatewayRequest,
  query: string,
): Promise<ClawHubSkillResult[]> {
  const res = asRecord(await request("skills.search", { query, limit: 20 }));
  return Array.isArray(res?.results) ? (res.results as ClawHubSkillResult[]) : [];
}

export function installSkill(request: GatewayRequest, slug: string): Promise<unknown> {
  return request("skills.install", { source: "clawhub", slug });
}

export function updateSkill(request: GatewayRequest, slug: string): Promise<unknown> {
  return request("skills.update", { source: "clawhub", slug });
}

// ── Config entry writes (read-modify-write under the baseHash guard) ────────

export type ConfigAgentEntry = {
  id: string;
  /** `null` is the merge patch's delete: JSON.stringify drops undefined, so clearing a saved
   *  value must go out as an explicit null (a merely absent key never removes anything). */
  name?: string | null;
  workspace?: string | null;
  model?: string | { primary?: string | null; fallbacks?: string[] } | null;
  skills?: string[] | null;
  tools?: {
    profile?: string | null;
    allow?: string[] | null;
    alsoAllow?: string[] | null;
    deny?: string[] | null;
  } | null;
};

type MutableConfig = {
  agents?: { defaultId?: string; list?: ConfigAgentEntry[] } & Record<string, unknown>;
} & Record<string, unknown>;

export type AgentConfigContext = {
  entry: ConfigAgentEntry | null;
  defaults: Record<string, unknown> | null;
  globalTools: Record<string, unknown> | null;
  /** The full resolved config + hash, for the read-modify-write patch. */
  snapshot: { raw: MutableConfig; hash: string } | null;
};

export async function fetchAgentConfigContext(
  request: GatewayRequest,
  agentId: string,
): Promise<AgentConfigContext> {
  const snapshot = await fetchConfigSnapshot(request);
  if (!snapshot.resolved) {
    return { entry: null, defaults: null, globalTools: null, snapshot: null };
  }
  const raw = snapshot.resolved as MutableConfig;
  const list = Array.isArray(raw.agents?.list) ? raw.agents!.list! : [];
  const entry = list.find((candidate) => candidate?.id === agentId) ?? null;
  return {
    entry,
    defaults: asRecord(raw.agents?.defaults) as Record<string, unknown> | null,
    globalTools: asRecord(raw.tools),
    snapshot: { raw, hash: snapshot.hash ?? "" },
  };
}

/** Reads the config, mutates one agent's entry, and writes the whole config back. */
export async function patchAgentEntry(
  request: GatewayRequest,
  agentId: string,
  mutate: (entry: ConfigAgentEntry) => void,
): Promise<void> {
  const context = await fetchAgentConfigContext(request, agentId);
  if (!context.snapshot) {
    throw new Error("config unavailable");
  }
  const raw = structuredClone(context.snapshot.raw) as MutableConfig;
  if (!Array.isArray(raw.agents?.list)) {
    raw.agents = { ...raw.agents, list: [] };
  }
  let entry = raw.agents!.list!.find((candidate) => candidate?.id === agentId);
  if (!entry) {
    entry = { id: agentId };
    raw.agents!.list!.push(entry);
  }
  mutate(entry);
  await patchConfig(request, { raw, baseHash: context.snapshot.hash });
}

/** Sets the default agent (config agents.defaultId), same read-modify-write guard. */
export async function setDefaultAgent(request: GatewayRequest, agentId: string): Promise<void> {
  const snapshot = await fetchConfigSnapshot(request);
  if (!snapshot.resolved) {
    throw new Error("config unavailable");
  }
  const raw = structuredClone(snapshot.resolved) as MutableConfig;
  raw.agents = { ...raw.agents, defaultId: agentId };
  await patchConfig(request, { raw, baseHash: snapshot.hash ?? "" });
}

// ── Cognitive (T5.3) — the handlers return UNAVAILABLE only when a store call fails, not when
// cognitive.enabled is false (verified against src/gateway/server-methods/cognitive.ts in
// review): with the layer disabled and populated stores, real data still renders. ──────────

export type PersonaUser = {
  userId: string;
  displayName?: string;
  domainCount?: number;
  trustScore?: number;
  phase?: string;
  lastActive?: number;
};

export type PersonaAgentList = { agentId: string; users: PersonaUser[] };

export async function fetchPersonaList(request: GatewayRequest): Promise<PersonaAgentList[]> {
  const res = asRecord(await request("cognitive.persona.list", {}));
  const agents = Array.isArray(res?.agents) ? res.agents : [];
  return agents.map((raw) => {
    const record = asRecord(raw) ?? {};
    return {
      agentId: String(record.agentId ?? ""),
      users: Array.isArray(record.users) ? (record.users as PersonaUser[]) : [],
    };
  });
}

export async function fetchPersonaDetail(
  request: GatewayRequest,
  agentId: string,
  userId: string,
): Promise<Record<string, unknown> | null> {
  return asRecord(await request("cognitive.persona.detail", { agentId, userId }));
}

export async function fetchInsights(
  request: GatewayRequest,
  agentId: string,
  userId: string,
): Promise<Record<string, unknown>[]> {
  const res = asRecord(await request("cognitive.insights.list", { agentId, userId }));
  const insights = Array.isArray(res?.insights) ? res.insights : [];
  return insights.map((raw) => asRecord(raw) ?? {});
}

export function submitInsightFeedback(
  request: GatewayRequest,
  agentId: string,
  userId: string,
  id: string,
  feedback: string,
): Promise<unknown> {
  return request("cognitive.insights.feedback", { agentId, userId, id, feedback });
}

export async function fetchEvolutionRecords(
  request: GatewayRequest,
  agentId: string,
  userId: string,
): Promise<Record<string, unknown>[]> {
  const res = asRecord(await request("cognitive.evolution.list", { agentId, userId }));
  const records = Array.isArray(res?.records) ? res.records : [];
  return records.map((raw) => asRecord(raw) ?? {});
}

export async function fetchEvolutionAudit(
  request: GatewayRequest,
  params: { operation?: string; actor?: string } = {},
): Promise<Record<string, unknown>[]> {
  const res = asRecord(await request("cognitive.evolution.audit", params));
  const entries = Array.isArray(res?.entries) ? res.entries : [];
  return entries.map((raw) => asRecord(raw) ?? {});
}

export async function fetchCorrectionUsers(
  request: GatewayRequest,
  agentId: string,
): Promise<string[]> {
  const res = asRecord(await request("cognitive.corrections.users", { agentId }));
  return Array.isArray(res?.userIds) ? (res.userIds as string[]) : [];
}

export async function fetchCorrections(
  request: GatewayRequest,
  agentId: string,
  userId: string,
): Promise<Record<string, unknown>[]> {
  const res = asRecord(await request("cognitive.corrections.list", { agentId, userId }));
  const corrections = Array.isArray(res?.corrections) ? res.corrections : [];
  return corrections.map((raw) => asRecord(raw) ?? {});
}

// ── Dialogues (T5.3) ────────────────────────────────────────────────────────────────────

export type DialogueFile = { filename: string; date?: string; time?: string; size?: number };

export type DialogueAgentList = { agentId: string; workspace?: string; dialogues: DialogueFile[] };

export async function fetchDialoguesList(request: GatewayRequest): Promise<DialogueAgentList[]> {
  const res = asRecord(await request("dialogues.list", {}));
  const agents = Array.isArray(res?.agents) ? res.agents : [];
  return agents.map((raw) => {
    const record = asRecord(raw) ?? {};
    return {
      agentId: String(record.agentId ?? ""),
      workspace: typeof record.workspace === "string" ? record.workspace : undefined,
      dialogues: Array.isArray(record.dialogues)
        ? record.dialogues.map((file) => {
            const fileRecord = asRecord(file) ?? {};
            return {
              filename: String(fileRecord.filename ?? ""),
              date: typeof fileRecord.date === "string" ? fileRecord.date : undefined,
              time: typeof fileRecord.time === "string" ? fileRecord.time : undefined,
              size: typeof fileRecord.size === "number" ? fileRecord.size : undefined,
            };
          })
        : [],
    };
  });
}

export async function fetchDialogueContent(
  request: GatewayRequest,
  agentId: string,
  filename: string,
): Promise<string | null> {
  const res = asRecord(await request("dialogues.get", { agentId, filename }));
  return typeof res?.content === "string" ? res.content : null;
}

// ── Cron (T5.4) — shapes from src/cron/{types,types-shared,service/ops}.ts and the
// server-methods/cron.ts handlers (verified 2026-12-20). ────────────────────────────────

export type CronJobState = {
  nextRunAtMs?: number;
  lastRunAtMs?: number;
  lastRunStatus?: string;
  lastStatus?: string;
  lastError?: string;
};

export type CronJob = {
  id: string;
  agentId?: string | null;
  sessionKey?: string;
  name: string;
  description?: string;
  enabled: boolean;
  deleteAfterRun?: boolean;
  schedule: Record<string, unknown>;
  sessionTarget: string;
  wakeMode: string;
  payload: Record<string, unknown>;
  delivery?: Record<string, unknown> | null;
  state?: CronJobState;
};

export type CronListPage = {
  jobs: CronJob[];
  total: number;
  hasMore: boolean;
  nextOffset: number | null;
};

export type CronStatusResult = { enabled: boolean; jobs: number; nextWakeAtMs?: number | null };

export async function fetchCronStatus(request: GatewayRequest): Promise<CronStatusResult> {
  const res = asRecord(await request("cron.status", {}));
  return {
    enabled: res?.enabled === true,
    jobs: typeof res?.jobs === "number" ? res.jobs : 0,
    nextWakeAtMs: typeof res?.nextWakeAtMs === "number" ? res.nextWakeAtMs : null,
  };
}

export async function fetchCronJobs(
  request: GatewayRequest,
  params: {
    query?: string;
    enabled?: "all" | "enabled" | "disabled";
    limit?: number;
    offset?: number;
  } = {},
): Promise<CronListPage> {
  const res = asRecord(
    await request("cron.list", {
      includeDisabled: true,
      query: params.query || undefined,
      enabled: params.enabled && params.enabled !== "all" ? params.enabled : undefined,
      limit: params.limit,
      offset: params.offset,
    }),
  );
  const jobs = Array.isArray(res?.jobs) ? (res.jobs as CronJob[]) : [];
  return {
    jobs,
    total: typeof res?.total === "number" ? res.total : jobs.length,
    hasMore: res?.hasMore === true,
    nextOffset: typeof res?.nextOffset === "number" ? res.nextOffset : null,
  };
}

export function addCronJob(
  request: GatewayRequest,
  job: Record<string, unknown>,
): Promise<unknown> {
  return request("cron.add", job);
}

export function updateCronJob(
  request: GatewayRequest,
  id: string,
  patch: Record<string, unknown>,
): Promise<unknown> {
  return request("cron.update", { id, patch });
}

export function removeCronJob(request: GatewayRequest, id: string): Promise<unknown> {
  return request("cron.remove", { id });
}

export function runCronJob(request: GatewayRequest, id: string): Promise<unknown> {
  return request("cron.run", { id, mode: "force" });
}

export type CronRunEntry = {
  ts?: number;
  jobId?: string;
  status?: string;
  durationMs?: number;
  error?: string;
  summary?: string;
  sessionKey?: string;
};

export async function fetchCronRuns(
  request: GatewayRequest,
  jobId: string,
  limit = 20,
): Promise<CronRunEntry[]> {
  const res = asRecord(await request("cron.runs", { scope: "job", id: jobId, limit }));
  return Array.isArray(res?.entries) ? (res.entries as CronRunEntry[]) : [];
}

// ── History (T5.4) — sessions.list/get/delete plus the compaction checkpoints (the three
// compaction verbs are NEW in the new UI; the old history page never had them). ──────────

export type SessionRow = {
  key: string;
  label?: string;
  displayName?: string;
  kind?: string;
  updatedAt?: number | null;
  totalTokens?: number;
};

export async function fetchSessions(request: GatewayRequest): Promise<SessionRow[]> {
  const res = asRecord(await request("sessions.list", {}));
  const sessions = Array.isArray(res?.sessions) ? res.sessions : [];
  return sessions.map((raw) => {
    const record = asRecord(raw) ?? {};
    return {
      key: String(record.key ?? ""),
      label: typeof record.label === "string" ? record.label : undefined,
      displayName: typeof record.displayName === "string" ? record.displayName : undefined,
      kind: typeof record.kind === "string" ? record.kind : undefined,
      updatedAt:
        typeof record.updatedAt === "number"
          ? record.updatedAt
          : record.updatedAt === null
            ? null
            : undefined,
      totalTokens: typeof record.totalTokens === "number" ? record.totalTokens : undefined,
    };
  });
}

export type TranscriptMessage = { role?: string; content?: unknown; timestamp?: number };

export async function fetchSessionMessages(
  request: GatewayRequest,
  key: string,
): Promise<TranscriptMessage[]> {
  const res = asRecord(await request("sessions.get", { key, limit: 200 }));
  const messages = Array.isArray(res?.messages) ? res.messages : [];
  return messages.map((raw) => {
    const record = asRecord(raw) ?? {};
    return {
      role: typeof record.role === "string" ? record.role : undefined,
      content: record.content,
      timestamp: typeof record.timestamp === "number" ? record.timestamp : undefined,
    };
  });
}

export function deleteSession(request: GatewayRequest, key: string): Promise<unknown> {
  return request("sessions.delete", { key, deleteTranscript: true });
}

export type CompactionCheckpoint = {
  checkpointId: string;
  createdAt?: number;
  reason?: string;
  tokensBefore?: number;
  tokensAfter?: number;
  summary?: string;
};

export async function fetchCompactionCheckpoints(
  request: GatewayRequest,
  key: string,
): Promise<CompactionCheckpoint[]> {
  const res = asRecord(await request("sessions.compaction.list", { key }));
  const checkpoints = Array.isArray(res?.checkpoints) ? res.checkpoints : [];
  return checkpoints.map((raw) => {
    const record = asRecord(raw) ?? {};
    return {
      checkpointId: String(record.checkpointId ?? ""),
      createdAt: typeof record.createdAt === "number" ? record.createdAt : undefined,
      reason: typeof record.reason === "string" ? record.reason : undefined,
      tokensBefore: typeof record.tokensBefore === "number" ? record.tokensBefore : undefined,
      tokensAfter: typeof record.tokensAfter === "number" ? record.tokensAfter : undefined,
      summary: typeof record.summary === "string" ? record.summary : undefined,
    };
  });
}

export type CompactionResult = { sourceKey?: string; key?: string };

export async function branchCompactionCheckpoint(
  request: GatewayRequest,
  key: string,
  checkpointId: string,
): Promise<CompactionResult> {
  const res = asRecord(await request("sessions.compaction.branch", { key, checkpointId }));
  return {
    sourceKey: typeof res?.sourceKey === "string" ? res.sourceKey : undefined,
    key: typeof res?.key === "string" ? res.key : undefined,
  };
}

export async function restoreCompactionCheckpoint(
  request: GatewayRequest,
  key: string,
  checkpointId: string,
): Promise<CompactionResult> {
  const res = asRecord(await request("sessions.compaction.restore", { key, checkpointId }));
  return {
    sourceKey: typeof res?.sourceKey === "string" ? res.sourceKey : undefined,
    key: typeof res?.key === "string" ? res.key : undefined,
  };
}

// ── Subsystem status (T5.5, the old settings status page's two health probes) ───────────────

export type CognitiveStatus = {
  enabled: boolean;
  users: number;
  domains: number;
  avgTrust: number | null;
  insights: number;
  corrections: number;
};

export async function fetchCognitiveStatus(request: GatewayRequest): Promise<CognitiveStatus> {
  const res = asRecord(await request("cognitive.status", {}));
  return {
    enabled: res?.enabled === true,
    users: typeof res?.users === "number" ? res.users : 0,
    domains: typeof res?.domains === "number" ? res.domains : 0,
    avgTrust: typeof res?.avgTrust === "number" ? res.avgTrust : null,
    insights: typeof res?.insights === "number" ? res.insights : 0,
    corrections: typeof res?.corrections === "number" ? res.corrections : 0,
  };
}

export type MemoryDoctorStatus = {
  provider?: string;
  embeddingOk: boolean;
  embeddingError?: string;
};

export async function fetchMemoryDoctorStatus(
  request: GatewayRequest,
): Promise<MemoryDoctorStatus> {
  const res = asRecord(await request("doctor.memory.status", {}));
  const embedding = asRecord(res?.embedding);
  return {
    provider: typeof res?.provider === "string" ? res.provider : undefined,
    embeddingOk: embedding?.ok === true,
    embeddingError: typeof embedding?.error === "string" ? embedding.error : undefined,
  };
}

export type SessionCompactResult = {
  compacted: boolean;
  reason?: string;
  tokensBefore?: number;
  tokensAfter?: number;
};

/** sessions.compact — the /compact command's RPC: fold the session's context now. */
export async function compactSession(
  request: GatewayRequest,
  key: string,
): Promise<SessionCompactResult> {
  const res = asRecord(await request("sessions.compact", { key }));
  const inner = asRecord(res?.result);
  return {
    compacted: res?.compacted === true,
    reason: typeof res?.reason === "string" ? res.reason : undefined,
    tokensBefore: typeof inner?.tokensBefore === "number" ? inner.tokensBefore : undefined,
    tokensAfter: typeof inner?.tokensAfter === "number" ? inner.tokensAfter : undefined,
  };
}

// ── Operations surface (T5.6): channels / voice / security / heartbeat / nodes / secrets ───

export type ChannelAccountSnapshot = {
  accountId?: string;
  enabled?: boolean;
  configured?: boolean;
  running?: boolean;
  lastInboundAt?: number | null;
  lastOutboundAt?: number | null;
  lastProbeAt?: number | null;
  detail?: string;
  [key: string]: unknown;
};

export type ChannelsStatus = {
  ts: number;
  channelOrder: string[];
  channelLabels: Record<string, string>;
  channels: Record<string, { configured?: boolean }>;
  channelAccounts: Record<
    string,
    { accounts: ChannelAccountSnapshot[]; defaultAccountId?: string }
  >;
};

export async function fetchChannelsStatus(
  request: GatewayRequest,
  probe: boolean,
): Promise<ChannelsStatus> {
  const res = asRecord(await request("channels.status", probe ? { probe: true } : {})) ?? {};
  const rawChannels = asRecord(res.channels);
  const rawAccounts = asRecord(res.channelAccounts);
  const rawLabels = asRecord(res.channelLabels);
  const order = Array.isArray(res.channelOrder)
    ? res.channelOrder.filter((x): x is string => typeof x === "string")
    : [];
  const channels: Record<string, { configured?: boolean }> = {};
  const accountsMap: ChannelsStatus["channelAccounts"] = {};
  const labels: Record<string, string> = {};
  for (const id of order) {
    const summary = asRecord(rawChannels?.[id]);
    channels[id] = { configured: summary?.configured === true };
    const inner = asRecord(rawAccounts?.[id]);
    const list = Array.isArray(inner?.accounts) ? inner.accounts : [];
    accountsMap[id] = {
      accounts: list.map((entry) => (asRecord(entry) ?? {}) as ChannelAccountSnapshot),
      defaultAccountId:
        typeof inner?.defaultAccountId === "string" ? inner.defaultAccountId : undefined,
    };
    const label = rawLabels?.[id];
    if (typeof label === "string") {
      labels[id] = label;
    }
  }
  return {
    ts: typeof res.ts === "number" ? res.ts : Date.now(),
    channelOrder: order,
    channelLabels: labels,
    channels,
    channelAccounts: accountsMap,
  };
}

export async function logoutChannel(
  request: GatewayRequest,
  channel: string,
): Promise<{ ok: boolean; detail?: string }> {
  const res = asRecord(await request("channels.logout", { channel })) ?? {};
  return {
    ok: res?.ok !== false,
    detail: typeof res?.detail === "string" ? res.detail : undefined,
  };
}

export type TtsStatus = {
  enabled: boolean;
  auto: boolean;
  provider: string;
  prefsPath?: string;
  providerStates: Array<{ id: string; label: string; configured: boolean }>;
};

export async function fetchTtsStatus(request: GatewayRequest): Promise<TtsStatus> {
  const res = asRecord(await request("tts.status", {})) ?? {};
  const states = Array.isArray(res.providerStates) ? res.providerStates : [];
  return {
    enabled: res.enabled === true,
    auto: res.auto === true,
    provider: typeof res.provider === "string" ? res.provider : "",
    prefsPath: typeof res.prefsPath === "string" ? res.prefsPath : undefined,
    providerStates: states
      .map((entry) => asRecord(entry))
      .filter((entry): entry is Record<string, unknown> => entry !== null)
      .map((entry) => ({
        id: typeof entry.id === "string" ? entry.id : "",
        label: typeof entry.label === "string" ? entry.label : "",
        configured: entry.configured === true,
      }))
      .filter((entry) => entry.id !== ""),
  };
}

export type TtsProviderEntry = {
  id: string;
  name: string;
  configured: boolean;
  models: string[];
  voices: string[];
};

export async function fetchTtsProviders(
  request: GatewayRequest,
): Promise<{ active: string; providers: TtsProviderEntry[] }> {
  const res = asRecord(await request("tts.providers", {})) ?? {};
  const list = Array.isArray(res.providers) ? res.providers : [];
  return {
    active: typeof res.active === "string" ? res.active : "",
    providers: list
      .map((entry) => asRecord(entry))
      .filter((entry): entry is Record<string, unknown> => entry !== null)
      .map((entry) => ({
        id: typeof entry.id === "string" ? entry.id : "",
        name: typeof entry.name === "string" ? entry.name : String(entry.id ?? ""),
        configured: entry.configured === true,
        models: Array.isArray(entry.models)
          ? entry.models.filter((m): m is string => typeof m === "string")
          : [],
        voices: Array.isArray(entry.voices)
          ? entry.voices.filter((v): v is string => typeof v === "string")
          : [],
      }))
      .filter((entry) => entry.id !== ""),
  };
}

export async function setTtsEnabled(request: GatewayRequest, enabled: boolean): Promise<void> {
  await request(enabled ? "tts.enable" : "tts.disable", {});
}

export async function setTtsProvider(request: GatewayRequest, provider: string): Promise<void> {
  await request("tts.setProvider", { provider });
}

export async function fetchVoiceWake(request: GatewayRequest): Promise<string[]> {
  const res = asRecord(await request("voicewake.get", {})) ?? {};
  const triggers = Array.isArray(res.triggers) ? res.triggers : [];
  return triggers.filter((t): t is string => typeof t === "string");
}

export async function setVoiceWake(request: GatewayRequest, triggers: string[]): Promise<string[]> {
  const res = asRecord(await request("voicewake.set", { triggers })) ?? {};
  const next = Array.isArray(res.triggers) ? res.triggers : triggers;
  return next.filter((t): t is string => typeof t === "string");
}

export type ExecApprovalsSnapshot = {
  path?: string;
  exists: boolean;
  hash?: string;
  file: {
    /** The file schema requires `version: 1` (ExecApprovalsFileSchema) — a save without it
     *  was rejected INVALID_REQUEST every time (review finding). */
    version?: 1;
    defaults?: {
      security?: string;
      ask?: string;
      askFallback?: string;
      autoAllowSkills?: boolean;
    };
    agents?: Record<string, unknown>;
  };
};

function execDefaultsOf(file: Record<string, unknown>): ExecApprovalsSnapshot["file"]["defaults"] {
  const defaults = asRecord(file.defaults) ?? {};
  return {
    security: typeof defaults?.security === "string" ? defaults.security : undefined,
    ask: typeof defaults?.ask === "string" ? defaults.ask : undefined,
    askFallback: typeof defaults?.askFallback === "string" ? defaults.askFallback : undefined,
    autoAllowSkills: defaults?.autoAllowSkills === true,
  };
}

function execSnapshotOf(res: Record<string, unknown>): ExecApprovalsSnapshot {
  const file = asRecord(res.file) ?? {};
  return {
    path: typeof res.path === "string" ? res.path : undefined,
    exists: res.exists === true,
    hash: typeof res.hash === "string" ? res.hash : undefined,
    file: {
      defaults: execDefaultsOf(file),
      agents: asRecord(file.agents) ?? undefined,
    },
  };
}

export async function fetchExecApprovals(request: GatewayRequest): Promise<ExecApprovalsSnapshot> {
  return execSnapshotOf(asRecord(await request("exec.approvals.get", {})) ?? {});
}

export async function setExecApprovals(
  request: GatewayRequest,
  file: ExecApprovalsSnapshot["file"],
  baseHash?: string,
): Promise<ExecApprovalsSnapshot> {
  // version is required by the wire schema (see ExecApprovalsSnapshot.file).
  return execSnapshotOf(
    asRecord(await request("exec.approvals.set", { file: { ...file, version: 1 }, baseHash })) ??
      {},
  );
}

export type HeartbeatEventView = {
  ts: number | null;
  status?: string;
  reason?: string;
  durationMs?: number;
};

export async function fetchLastHeartbeat(request: GatewayRequest): Promise<HeartbeatEventView> {
  const res = asRecord(await request("last-heartbeat", {})) ?? {};
  return {
    ts: typeof res.ts === "number" ? res.ts : null,
    status: typeof res.status === "string" ? res.status : undefined,
    reason: typeof res.reason === "string" ? res.reason : undefined,
    durationMs: typeof res.durationMs === "number" ? res.durationMs : undefined,
  };
}

export async function setHeartbeats(request: GatewayRequest, enabled: boolean): Promise<void> {
  await request("set-heartbeats", { enabled });
}

export async function sendWake(
  request: GatewayRequest,
  params: { mode: "now" | "next-heartbeat"; text: string },
): Promise<void> {
  await request("wake", params);
}

export type NodePairPending = {
  requestId: string;
  nodeId: string;
  displayName?: string;
  platform?: string;
  ts?: number;
  requiredApproveScopes?: string[];
};

export type NodeEntry = {
  nodeId: string;
  displayName?: string;
  platform?: string;
  version?: string;
  connected?: boolean;
  paired?: boolean;
  caps?: string[];
  remoteIp?: string;
  clientMode?: string;
};

export async function fetchNodes(
  request: GatewayRequest,
): Promise<{ nodes: NodeEntry[]; pending: NodePairPending[] }> {
  const res = asRecord(await request("node.list", {})) ?? {};
  const rawNodes = Array.isArray(res.nodes) ? res.nodes : [];
  const nodes = rawNodes
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .map((entry) => {
      const effective = asRecord(entry.effective) ?? {};
      const live = asRecord(entry.live);
      return {
        nodeId: typeof entry.nodeId === "string" ? entry.nodeId : "",
        displayName: typeof effective.displayName === "string" ? effective.displayName : undefined,
        platform: typeof effective.platform === "string" ? effective.platform : undefined,
        version: typeof effective.version === "string" ? effective.version : undefined,
        connected: live !== null || effective.connected === true,
        paired: entry.nodePairing !== undefined || effective.paired === true,
        caps: Array.isArray(effective.caps)
          ? effective.caps.filter((c): c is string => typeof c === "string")
          : [],
        remoteIp: typeof effective.remoteIp === "string" ? effective.remoteIp : undefined,
        clientMode: typeof effective.clientMode === "string" ? effective.clientMode : undefined,
      };
    })
    .filter((entry) => entry.nodeId !== "");
  const pair = asRecord(await request("node.pair.list", {})) ?? {};
  const rawPending = Array.isArray(pair.pending) ? pair.pending : [];
  const pending = rawPending
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .map((entry) => ({
      requestId: typeof entry.requestId === "string" ? entry.requestId : "",
      nodeId: typeof entry.nodeId === "string" ? entry.nodeId : "",
      displayName: typeof entry.displayName === "string" ? entry.displayName : undefined,
      platform: typeof entry.platform === "string" ? entry.platform : undefined,
      ts: typeof entry.ts === "number" ? entry.ts : undefined,
      requiredApproveScopes: Array.isArray(entry.requiredApproveScopes)
        ? entry.requiredApproveScopes.filter((s): s is string => typeof s === "string")
        : [],
    }))
    .filter((entry) => entry.requestId !== "");
  return { nodes, pending };
}

export async function describeNode(
  request: GatewayRequest,
  nodeId: string,
): Promise<Record<string, unknown>> {
  return asRecord(await request("node.describe", { nodeId })) ?? {};
}

export async function renameNode(
  request: GatewayRequest,
  nodeId: string,
  displayName: string,
): Promise<void> {
  await request("node.rename", { nodeId, displayName });
}

export async function decideNodePair(
  request: GatewayRequest,
  requestId: string,
  approve: boolean,
): Promise<void> {
  await request(approve ? "node.pair.approve" : "node.pair.reject", { requestId });
}

export type SecretsResolveView = {
  setPaths: string[];
  diagnostics: string[];
  inactiveRefPaths: string[];
};

/** secrets.resolve — the UI renders only paths/diagnostics; assignment VALUES are never read. */
export async function resolveSecrets(
  request: GatewayRequest,
  commandName: string,
  targetIds: string[],
): Promise<SecretsResolveView> {
  const res = asRecord(await request("secrets.resolve", { commandName, targetIds })) ?? {};
  const assignments = Array.isArray(res.assignments) ? res.assignments : [];
  const setPaths = assignments
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== null)
    .map((entry) => (typeof entry.path === "string" ? entry.path : ""))
    .filter(Boolean);
  const diagnostics = Array.isArray(res.diagnostics)
    ? res.diagnostics.filter((d): d is string => typeof d === "string")
    : [];
  const inactiveRefPaths = Array.isArray(res.inactiveRefPaths)
    ? res.inactiveRefPaths.filter((d): d is string => typeof d === "string")
    : [];
  return { setPaths, diagnostics, inactiveRefPaths };
}

export async function reloadSecrets(request: GatewayRequest): Promise<number> {
  const res = asRecord(await request("secrets.reload", {})) ?? {};
  return typeof res.warningCount === "number" ? res.warningCount : 0;
}

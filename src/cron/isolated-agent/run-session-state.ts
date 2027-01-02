import type { LiveSessionModelSelection } from "../../agents/live-model-switch.js";
import type { SkillSnapshot } from "../../agents/skills.js";
import type { SessionEntry } from "../../config/sessions.js";
import type { resolveCronSession } from "./session.js";

type MutableSessionStore = Record<string, SessionEntry>;

export type MutableCronSessionEntry = SessionEntry;
export type MutableCronSession = ReturnType<typeof resolveCronSession> & {
  store: MutableSessionStore;
  sessionEntry: MutableCronSessionEntry;
};
export type CronLiveSelection = LiveSessionModelSelection;

type UpdateSessionStore = (
  storePath: string,
  update: (store: MutableSessionStore) => void,
) => Promise<void>;

export type PersistCronSessionEntry = () => Promise<void>;

export function createPersistCronSessionEntry(params: {
  isFastTestEnv: boolean;
  cronSession: MutableCronSession;
  agentSessionKey: string;
  runSessionKey: string;
  updateSessionStore: UpdateSessionStore;
}): PersistCronSessionEntry {
  return async () => {
    if (params.isFastTestEnv) {
      return;
    }
    params.cronSession.store[params.agentSessionKey] = params.cronSession.sessionEntry;
    if (params.runSessionKey !== params.agentSessionKey) {
      params.cronSession.store[params.runSessionKey] = params.cronSession.sessionEntry;
    }
    await params.updateSessionStore(params.cronSession.storePath, (store) => {
      store[params.agentSessionKey] = params.cronSession.sessionEntry;
      if (params.runSessionKey !== params.agentSessionKey) {
        store[params.runSessionKey] = params.cronSession.sessionEntry;
      }
    });
  };
}

export async function persistCronSkillsSnapshotIfChanged(params: {
  isFastTestEnv: boolean;
  cronSession: MutableCronSession;
  skillsSnapshot: SkillSnapshot;
  nowMs: number;
  persistSessionEntry: PersistCronSessionEntry;
}) {
  if (
    params.isFastTestEnv ||
    params.skillsSnapshot === params.cronSession.sessionEntry.skillsSnapshot
  ) {
    return;
  }
  params.cronSession.sessionEntry = {
    ...params.cronSession.sessionEntry,
    updatedAt: params.nowMs,
    skillsSnapshot: params.skillsSnapshot,
  };
  await params.persistSessionEntry();
}

export function markCronSessionPreRun(params: {
  entry: MutableCronSessionEntry;
  provider: string;
  model: string;
}) {
  params.entry.modelProvider = params.provider;
  params.entry.model = params.model;
  params.entry.systemSent = true;
}

/** How a cron job's run ended, as far as its session row is concerned. */
export type CronRunEndOutcome = "ok" | "error" | "aborted";

const RUN_STATUS_BY_OUTCOME: Record<CronRunEndOutcome, SessionEntry["status"]> = {
  ok: "done",
  error: "failed",
  // The cron service aborts a run for one reason: its timeout (executeJobCoreWithTimeout).
  aborted: "timeout",
};

/**
 * The job marks its own session row `running`. The row is what the Control UI reads for 「在干活」,
 * and until 2027-01-02 only the gateway's chat path wrote it, off agent events and on a best
 * effort — a run whose end event never reached the writer left the row `running` for days (a
 * production row survived two restarts that way). The fields are the ones that writer sets, so
 * the two never disagree; `abortedLastRun` is left to it (it is a subagent flag).
 */
export function markCronSessionRunStarted(params: {
  entry: MutableCronSessionEntry;
  nowMs: number;
}) {
  params.entry.status = "running";
  params.entry.startedAt = params.nowMs;
  params.entry.endedAt = undefined;
  params.entry.runtimeMs = undefined;
  params.entry.updatedAt = params.nowMs;
}

/**
 * The job settles its own row with its own outcome when it ends, whatever became of the agent
 * events. The runtime is this run's — the end minus the start `markCronSessionRunStarted` wrote.
 */
export function markCronSessionRunEnded(params: {
  entry: MutableCronSessionEntry;
  outcome: CronRunEndOutcome;
  nowMs: number;
}) {
  const endedAt = params.nowMs;
  const startedAt = params.entry.startedAt;
  params.entry.status = RUN_STATUS_BY_OUTCOME[params.outcome];
  params.entry.endedAt = endedAt;
  if (typeof startedAt === "number" && Number.isFinite(startedAt) && startedAt <= endedAt) {
    params.entry.runtimeMs = endedAt - startedAt;
  }
  params.entry.updatedAt = endedAt;
}

export function syncCronSessionLiveSelection(params: {
  entry: MutableCronSessionEntry;
  liveSelection: CronLiveSelection;
}) {
  params.entry.modelProvider = params.liveSelection.provider;
  params.entry.model = params.liveSelection.model;
  if (params.liveSelection.authProfileId) {
    params.entry.authProfileOverride = params.liveSelection.authProfileId;
    params.entry.authProfileOverrideSource = params.liveSelection.authProfileIdSource;
    if (params.liveSelection.authProfileIdSource === "auto") {
      params.entry.authProfileOverrideCompactionCount = params.entry.compactionCount ?? 0;
    } else {
      delete params.entry.authProfileOverrideCompactionCount;
    }
    return;
  }
  delete params.entry.authProfileOverride;
  delete params.entry.authProfileOverrideSource;
  delete params.entry.authProfileOverrideCompactionCount;
}

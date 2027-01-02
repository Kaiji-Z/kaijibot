import { loadSessionStore, updateSessionStore } from "../config/sessions.js";
import {
  resolveAllAgentSessionStoreTargetsSync,
  type SessionStoreTarget,
} from "../config/sessions/targets.js";
import type { KaijiBotConfig } from "../config/types.kaijibot.js";

/**
 * Closes the session rows a previous gateway process left `running`.
 *
 * At boot no run of this process is in flight, so a row that still says `running` is a
 * leftover: a process that died mid-run, or an end its best-effort writer never received
 * (`src/gateway/session-lifecycle-state.ts`, off agent events). Nothing closed such rows until
 * 2027-01-02 — a production row stayed `running` for three days across two restarts, and the
 * Control UI showed the bot 「在干活」 the whole time (`ui/src/domain/bot-status.ts`).
 *
 * A leftover is settled as the gateway's own kill would settle it: `status: "killed"`, the
 * boot time as its end, the runtime as that end minus the row's start, and the same time as its
 * update. `abortedLastRun` is left alone — it is the subagent flag orphan recovery reads.
 * A store is read first and written only when it has a leftover; a store that cannot be settled
 * is reported and the others go on.
 */

export type LeftoverRunningSessionReport = {
  /** The stores looked at. */
  stores: number;
  /** The rows that said `running` and were closed. */
  closed: Array<{ storePath: string; sessionKey: string; startedAt?: number }>;
  /** The stores that could not be settled, with the reason; their rows stay as they were. */
  failed: Array<{ storePath: string; error: string }>;
};

export async function closeLeftoverRunningSessions(params: {
  cfg: KaijiBotConfig;
  nowMs?: number;
  /** The stores to look at; every agent's by default. */
  targets?: SessionStoreTarget[];
  updateStore?: typeof updateSessionStore;
}): Promise<LeftoverRunningSessionReport> {
  const nowMs = params.nowMs ?? Date.now();
  const updateStore = params.updateStore ?? updateSessionStore;
  const targets = params.targets ?? resolveAllAgentSessionStoreTargetsSync(params.cfg);
  const report: LeftoverRunningSessionReport = { stores: targets.length, closed: [], failed: [] };

  for (const target of targets) {
    let leftovers: Array<{ sessionKey: string; startedAt?: number }> = [];
    try {
      const store = loadSessionStore(target.storePath, { skipCache: true });
      for (const [sessionKey, entry] of Object.entries(store)) {
        if (entry.status === "running") {
          leftovers.push(
            typeof entry.startedAt === "number"
              ? { sessionKey, startedAt: entry.startedAt }
              : { sessionKey },
          );
        }
      }
      if (leftovers.length === 0) {
        continue;
      }
      // Only the rows the read found: a run that came up between the read and this write under
      // the lock is not a leftover.
      const leftoverKeys = new Set(leftovers.map((row) => row.sessionKey));
      await updateStore(target.storePath, (store) => {
        for (const [sessionKey, entry] of Object.entries(store)) {
          if (!leftoverKeys.has(sessionKey) || entry.status !== "running") {
            continue;
          }
          entry.status = "killed";
          entry.endedAt = nowMs;
          if (isSettleableStart(entry.startedAt, nowMs)) {
            entry.runtimeMs = nowMs - entry.startedAt;
          }
          entry.updatedAt = nowMs;
        }
      });
      report.closed.push(...leftovers.map((row) => ({ storePath: target.storePath, ...row })));
    } catch (err) {
      report.failed.push({ storePath: target.storePath, error: String(err) });
    }
  }

  return report;
}

/**
 * The boot step: the sweep with its outcome said in the gateway log. It never throws — a store
 * that cannot be read or written must not keep the gateway from starting.
 */
export async function closeLeftoverRunningSessionsOnStartup(params: {
  cfg: KaijiBotConfig;
  nowMs?: number;
  warn: (message: string) => void;
  targets?: SessionStoreTarget[];
  updateStore?: typeof updateSessionStore;
}): Promise<void> {
  try {
    const report = await closeLeftoverRunningSessions({
      cfg: params.cfg,
      ...(params.nowMs !== undefined ? { nowMs: params.nowMs } : {}),
      ...(params.targets ? { targets: params.targets } : {}),
      ...(params.updateStore ? { updateStore: params.updateStore } : {}),
    });
    if (report.closed.length > 0) {
      params.warn(
        `closed ${report.closed.length} session row(s) left running by a previous gateway: ` +
          report.closed.map((row) => row.sessionKey).join(", "),
      );
    }
    for (const failure of report.failed) {
      params.warn(
        `leftover running session rows could not be closed in ${failure.storePath}: ${failure.error}`,
      );
    }
  } catch (err) {
    params.warn(`leftover running session cleanup failed on startup: ${String(err)}`);
  }
}

function isSettleableStart(startedAt: number | undefined, nowMs: number): startedAt is number {
  return (
    typeof startedAt === "number" &&
    Number.isFinite(startedAt) &&
    startedAt > 0 &&
    startedAt <= nowMs
  );
}

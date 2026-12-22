import { useI18n } from "../../../i18n/index.ts";
import { useStores } from "../../../state/stores-context.tsx";

// The info rail's 协调 tab: the rooms the bot sits in and its subtask lanes thumbnail (the
// recent non-main runs). Bots work together through rooms and spawned subtasks only — the
// handoff lists that used to be here went with the handoff feature (operator decision
// 2026-12-22).

export function CoordinationTab({ botId }: { botId: string }) {
  const { t } = useI18n();
  const stores = useStores();
  const bots = stores.bots();
  const coordination = stores.coordination();

  const rooms = coordination.rooms.filter((room) => room.memberAgentIds.includes(botId));
  // Subtask lanes: the recent runs of this bot outside its main session (spawned children).
  const lanes = Object.values(bots.runs)
    .filter(
      (run) =>
        run.botId === botId &&
        run.sessionKey &&
        !run.sessionKey.endsWith(":main") &&
        // Room sessions are `agent:<id>:dashboard:<uuid>` (sessions.create without a key),
        // not `room:` — the dashboard prefix is what actually excludes them.
        !run.sessionKey.includes(":dashboard:"),
    )
    .toSorted((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
    .slice(0, 4);
  const maxLaneMs = Math.max(
    1,
    ...lanes.map((run) => (run.endedAt ?? Date.now()) - (run.startedAt ?? 0)),
  );

  const empty = rooms.length === 0 && lanes.length === 0;

  return (
    <div className="info-panel__body" data-testid="info-coordination">
      {empty ? <p className="info-empty">{t("info.coordinationEmpty")}</p> : null}
      {rooms.length > 0 ? <div className="info-section">{t("info.coordRooms")}</div> : null}
      {rooms.map((room) => (
        <div key={room.id} className="info-row" data-testid="info-coord-room">
          <span className="info-row__label">{t("nav.rooms")}</span>
          <span>{room.name}</span>
        </div>
      ))}
      {lanes.length > 0 ? <div className="info-section">{t("info.coordLanes")}</div> : null}
      {lanes.map((run) => {
        const durationMs = (run.endedAt ?? Date.now()) - (run.startedAt ?? 0);
        return (
          <div key={run.runId} className="info-row info-row--lane" data-testid="info-coord-lane">
            <span className="info-row__label">{t(`run.state.${run.state}`)}</span>
            <span className="info-lane" aria-hidden>
              <span
                className="info-lane__bar"
                data-state={run.state}
                style={{
                  width: `${Math.min(100, Math.max(10, (durationMs / maxLaneMs) * 100))}%`,
                }}
              />
            </span>
          </div>
        );
      })}
    </div>
  );
}

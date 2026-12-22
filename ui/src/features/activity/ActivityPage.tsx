import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hasDetailsColumn, hasSelectorColumn } from "../../app/breakpoints.ts";
import { appRouter } from "../../app/router.ts";
import { useShell } from "../../app/shell-context.tsx";
import { useLayout } from "../../app/useLayout.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { ActivityFilters, ActivityViewSwitch, useActivityControls } from "./ActivityNav.tsx";
import { laneRunsOf, wallRowsOf, type LaneRun, type WallRow } from "./derive.ts";

// The 动态 page (spec §5.8): two views over the rolling connect buffer — the event wall (one row
// per edge: time, bot, verb, object, duration, outcome) and the swim-lane timeline (one bar per
// run per bot lane, subagent runs nested inside). The view and the filters live in the address
// (activity-params.ts): the selector column writes it from 960 px, the page's own header writes
// it on the phone and the narrow layout. 暂停滚动 (stops the wall's auto-scroll and freezes the
// timeline clock) and the 「从 hh:mm 连接起」 anchor stay in the header.

const WINDOWS: ReadonlyArray<{ ms: number; key: string }> = [
  { ms: 3_600_000, key: "activity.window1h" },
  { ms: 21_600_000, key: "activity.window6h" },
  { ms: 86_400_000, key: "activity.window24h" },
];

function hhmm(ms: number): string {
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

function hhmmss(ms: number): string {
  const at = new Date(ms);
  const h = String(at.getHours()).padStart(2, "0");
  const m = String(at.getMinutes()).padStart(2, "0");
  const s = String(at.getSeconds()).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** One wall event's cells: time, the bot's tile, the verb, what it touched, how long, how it went. */
function RowCells({ row, botName }: { row: WallRow; botName: string }) {
  const { t } = useI18n();
  return (
    <>
      <span className="activity-row__time">{hhmmss(row.at)}</span>
      <span className="activity-row__bot" aria-hidden>
        {botName.slice(0, 1).toUpperCase()}
      </span>
      <span className="activity-row__verb">{t(row.verbKey)}</span>
      <span className="activity-row__object">{row.object}</span>
      <span className="activity-row__duration">
        {row.durationMs !== undefined ? formatDuration(row.durationMs, t) : ""}
      </span>
      <span className={`activity-row__outcome is-${row.outcome}`}>
        {t(`activity.outcome${cap(row.outcome)}`)}
      </span>
    </>
  );
}

export function ActivityPage() {
  const { t } = useI18n();
  const stores = useStores();
  const layout = useLayout();
  const version = useSyncExternalStore(stores.activity.subscribe, stores.activity.version);
  const { current, set, bots } = useActivityControls();
  // Without a selector column the page's header carries the view switch and the filters; where
  // the details can be shown (the wide layout's column, a sheet from 960, a drawer below) a wall
  // row can be picked for it.
  const ownControls = !hasSelectorColumn(layout);
  const drawerLayout = layout === "phone" || layout === "narrow";
  const canPick = hasDetailsColumn(layout) || layout === "medium" || drawerLayout;
  const shell = useShell();
  const [paused, setPaused] = useState(false);
  const [windowMs, setWindowMs] = useState(WINDOWS[0]!.ms);
  const [now, setNow] = useState(() => Date.now());
  const wallRef = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);

  // The timeline clock ticks once a second while live; pausing freezes it at that moment —
  // running bars stop stretching and screenshots stay stable.
  useEffect(() => {
    if (paused) {
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [paused]);

  // Auto-scroll follows the newest rows while the user sits near the bottom; 暂停滚动 stops it.
  useEffect(() => {
    const el = wallRef.current;
    if (!el || paused || !stickToBottom.current) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [version, paused]);

  const entries = stores.activity.items();
  const connectAtMs = stores.activity.connectAt();
  const botNameOf = (id: string | null) =>
    (id ? bots.find((bot) => bot.id === id)?.name : undefined) || id || "?";

  const onWallScroll = () => {
    const el = wallRef.current;
    if (!el) {
      return;
    }
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const rows = wallRowsOf(entries).filter(
    (row) =>
      (current.bot === "*" || row.botId === current.bot) &&
      (current.category === "*" || row.category === current.category),
  );
  const runs = laneRunsOf(entries, now);

  // Lanes in bot-list order first, then bots the list does not know yet.
  const laneIds: Array<string | null> = bots.map((bot) => bot.id);
  for (const run of runs) {
    if (!laneIds.includes(run.botId)) {
      laneIds.push(run.botId);
    }
  }

  const windowStart = now - windowMs;

  const barBox = (run: LaneRun): { left: string; width: string } => {
    const start = Math.max(run.startMs, windowStart);
    const end = Math.min(run.endMs ?? now, now);
    const left = ((start - windowStart) / windowMs) * 100;
    const width = Math.max(0.6, ((end - start) / windowMs) * 100);
    return { left: `${Math.max(0, left)}%`, width: `${width}%` };
  };

  const childBox = (child: LaneRun, parent: LaneRun): { left: string; width: string } => {
    const parentEnd = parent.endMs ?? now;
    const span = Math.max(1, parentEnd - parent.startMs);
    const start = Math.max(child.startMs, parent.startMs);
    const end = Math.min(child.endMs ?? now, parentEnd);
    const left = ((start - parent.startMs) / span) * 100;
    const width = Math.max(1.5, ((end - start) / span) * 100);
    return { left: `${Math.max(0, left)}%`, width: `${width}%` };
  };

  // A bar has always opened its run's conversation; the details column lists the runs of the
  // window for anyone who wants to read one first.
  const openRun = (run: LaneRun) => {
    if (!run.botId) {
      return;
    }
    appRouter.navigate("bot", { id: run.botId, session: run.sessionKey });
  };

  return (
    <section className="activity-page" data-testid="activity-page">
      <header className="activity-header">
        <span className="activity-since" data-testid="activity-since">
          {t("activity.since", { time: hhmm(connectAtMs) })}
        </span>
        {ownControls ? <ActivityViewSwitch view={current.view} /> : null}
        <button
          type="button"
          className="activity-pause"
          aria-pressed={paused}
          data-testid="activity-pause"
          onClick={() => setPaused((value) => !value)}
        >
          {paused ? t("activity.paused") : t("activity.pause")}
        </button>
      </header>

      {current.view === "wall" ? (
        <>
          {ownControls ? <ActivityFilters bots={bots} current={current} /> : null}
          <div
            className="activity-wall"
            data-testid="activity-wall"
            ref={wallRef}
            onScroll={onWallScroll}
          >
            {rows.length === 0 ? (
              <p className="activity-empty">{t("activity.empty")}</p>
            ) : (
              rows.map((row) => {
                const cells = <RowCells row={row} botName={botNameOf(row.botId)} />;
                return canPick ? (
                  <button
                    key={row.id}
                    type="button"
                    className={`activity-row${row.id === current.row ? " is-active" : ""}`}
                    data-testid="activity-row"
                    data-category={row.category}
                    data-row-id={row.id}
                    aria-pressed={row.id === current.row}
                    onClick={() => {
                      const picking = row.id !== current.row;
                      set({ row: picking ? row.id : null });
                      // On the phone and the narrow layout the details live in the drawer:
                      // picking a row is what opens it.
                      if (picking && drawerLayout) {
                        shell.openInspector();
                      }
                    }}
                  >
                    {cells}
                  </button>
                ) : (
                  <div
                    key={row.id}
                    className="activity-row"
                    data-testid="activity-row"
                    data-category={row.category}
                    data-row-id={row.id}
                  >
                    {cells}
                  </div>
                );
              })
            )}
          </div>
        </>
      ) : (
        <div className="activity-timeline" data-testid="activity-timeline" data-now={String(now)}>
          <div className="activity-windows" role="group">
            {WINDOWS.map(({ ms, key }) => (
              <button
                key={ms}
                type="button"
                className={windowMs === ms ? "is-active" : ""}
                data-testid={`activity-window-${ms}`}
                onClick={() => setWindowMs(ms)}
              >
                {t(key)}
              </button>
            ))}
          </div>
          <div className="activity-axis" aria-hidden>
            {[0, 0.25, 0.5, 0.75, 1].map((point) => (
              <span key={point} style={{ left: `${point * 100}%` }}>
                {hhmm(windowStart + point * windowMs)}
              </span>
            ))}
          </div>
          {laneIds.length === 0 ? <p className="activity-empty">{t("activity.empty")}</p> : null}
          {laneIds.map((laneId) => {
            const laneRuns = runs.filter((run) => run.botId === laneId);
            const visible = laneRuns.filter(
              (run) => !run.parentId && (run.endMs ?? now) > windowStart,
            );
            if (laneRuns.length === 0) {
              return null;
            }
            return (
              <div key={laneId ?? "?"} className="activity-lane" data-testid="activity-lane">
                <span className="activity-lane__name">
                  <span className="activity-lane__avatar" aria-hidden>
                    {botNameOf(laneId).slice(0, 1).toUpperCase()}
                  </span>
                  {botNameOf(laneId)}
                </span>
                <div className="activity-lane__track">
                  {visible.map((run) => {
                    const children = laneRuns.filter((child) => child.parentId === run.runId);
                    return (
                      <button
                        key={run.runId}
                        type="button"
                        className={`activity-bar is-${run.state}`}
                        data-testid="activity-bar"
                        data-state={run.state}
                        data-run-id={run.runId}
                        style={barBox(run)}
                        title={`${t(`activity.lane${cap(run.state)}`)} · ${hhmmss(run.startMs)}`}
                        onClick={() => openRun(run)}
                      >
                        {children.map((child) => (
                          <span
                            key={child.runId}
                            className={`activity-bar__sub is-${child.state}`}
                            data-testid="activity-bar-sub"
                            style={childBox(child, run)}
                          />
                        ))}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { appRouter } from "../../app/router.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { laneRunsOf, wallRowsOf, type LaneRun, type WallCategory } from "./derive.ts";

// The 动态 page (spec 5.8): two views over the rolling connect buffer — the event wall (one row
// per edge: time, bot, verb, object, duration, outcome) and the swim-lane timeline (one bar per
// run per bot lane, subagent runs nested inside). Filters, the 暂停滚动 switch (stops the wall's
// auto-scroll and freezes the timeline clock) and the 「从 hh:mm 连接起」 anchor live in the
// header.

const CATEGORIES: ReadonlyArray<WallCategory> = ["tool", "message", "subtask", "approval", "error"];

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

export function ActivityPage() {
  const { t } = useI18n();
  const stores = useStores();
  const version = useSyncExternalStore(stores.activity.subscribe, stores.activity.version);
  const bots = stores.bots((state) => state.bots);
  const [view, setView] = useState<"wall" | "timeline">("wall");
  const [paused, setPaused] = useState(false);
  const [botFilter, setBotFilter] = useState("*");
  const [category, setCategory] = useState<WallCategory | "*">("*");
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
      (botFilter === "*" || row.botId === botFilter) &&
      (category === "*" || row.category === category),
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
        <div className="activity-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={view === "wall"}
            data-testid="activity-view-wall"
            onClick={() => setView("wall")}
          >
            {t("activity.viewWall")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "timeline"}
            data-testid="activity-view-timeline"
            onClick={() => setView("timeline")}
          >
            {t("activity.viewTimeline")}
          </button>
        </div>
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

      {view === "wall" ? (
        <>
          <div className="activity-filters">
            <span className="select-wrap">
              <select
                className="activity-filter-bot"
                data-testid="activity-filter-bot"
                value={botFilter}
                onChange={(event) => setBotFilter(event.target.value)}
                aria-label={t("activity.filterBot")}
              >
                <option value="*">{t("activity.filterAllBots")}</option>
                {bots.map((bot) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
              </select>
            </span>
            <div className="activity-filter-cats" role="group">
              <button
                type="button"
                className={category === "*" ? "is-active" : ""}
                data-testid="activity-filter-cat-all"
                onClick={() => setCategory("*")}
              >
                {t("activity.catAll")}
              </button>
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={category === cat ? "is-active" : ""}
                  data-testid={`activity-filter-cat-${cat}`}
                  onClick={() => setCategory(cat)}
                >
                  {t(`activity.cat${cap(cat)}`)}
                </button>
              ))}
            </div>
          </div>
          <div
            className="activity-wall"
            data-testid="activity-wall"
            ref={wallRef}
            onScroll={onWallScroll}
          >
            {rows.length === 0 ? (
              <p className="activity-empty">{t("activity.empty")}</p>
            ) : (
              rows.map((row) => (
                <div
                  key={row.id}
                  className="activity-row"
                  data-testid="activity-row"
                  data-category={row.category}
                >
                  <span className="activity-row__time">{hhmmss(row.at)}</span>
                  <span className="activity-row__bot" aria-hidden>
                    {botNameOf(row.botId).slice(0, 1).toUpperCase()}
                  </span>
                  <span className="activity-row__verb">{t(row.verbKey)}</span>
                  <span className="activity-row__object">{row.object}</span>
                  <span className="activity-row__duration">
                    {row.durationMs !== undefined ? formatDuration(row.durationMs, t) : ""}
                  </span>
                  <span className={`activity-row__outcome is-${row.outcome}`}>
                    {t(`activity.outcome${cap(row.outcome)}`)}
                  </span>
                </div>
              ))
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

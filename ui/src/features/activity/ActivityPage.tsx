import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hasDetailsColumn, hasSelectorColumn } from "../../app/breakpoints.ts";
import { appRouter } from "../../app/router.ts";
import { useShell } from "../../app/shell-context.tsx";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useLayout } from "../../app/useLayout.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { ActivityBoard, useBoardCards } from "./ActivityBoard.tsx";
import { ActivityFilters, ActivityViewSwitch, useActivityControls } from "./ActivityNav.tsx";
import { backfillActivity } from "./backfill.ts";
import { laneRunsOf, wallRowsOf, type LaneRun, type WallRow } from "./derive.ts";
import type { DiaryCard } from "./diary.ts";
import { DiaryStream } from "./DiaryStream.tsx";

// The 动态 page (spec §5.8) has four views over the rolling buffer (spec §14.3). The diary — the
// default on every screen size since 2026-12-30 (D1) — is one card per thing that happened. The
// board — the default from 2026-12-22 until that decision — puts every conversation that did
// something in the wall's day in the column of where it stands. The event wall lists one row per
// edge (time, bot, verb, object, duration, outcome); the swim-lane timeline lays one bar per run
// per bot lane, subagent runs nested inside. The view and the filters live in the address (activity-params.ts): the
// selector column writes it from 960 px, the page's own header writes it on the phone and the
// narrow layout. 暂停滚动 (stops the wall's auto-scroll and freezes the timeline clock) and the
// 「从 hh:mm 连接起」 anchor stay in the header.
//
// What happened before the page connected is not in the buffer; on the first visit (once the
// sessions are in) the page reads the recent conversations' transcripts into it (backfill.ts), so
// every view starts further back than the connection.
//
// What the details column (the sheet, the drawer) is about is the address's too: a wall row
// (`?row=`), a timeline run (`?run=`) or, on the diary, a card (`?item=`, D2).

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

/** Waits before the history read is tried again after every conversation refused it. */
const BACKFILL_RETRY_MS: ReadonlyArray<number> = [3_000, 10_000, 30_000];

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
  const connection = useGatewayConnection();
  const version = useSyncExternalStore(stores.activity.subscribe, stores.activity.version);
  const { current, set, bots } = useActivityControls();
  // Without a selector column the page's header carries the view switch and the filters; where
  // the details can be shown (the wide layout's column, a sheet from 960, a drawer below) a
  // diary card or a wall row can be picked for them.
  const ownControls = !hasSelectorColumn(layout);
  const drawerLayout = layout === "phone" || layout === "narrow";
  const canPick = hasDetailsColumn(layout) || layout === "medium" || drawerLayout;
  const shell = useShell();
  const [paused, setPaused] = useState(false);
  const [windowMs, setWindowMs] = useState(WINDOWS[0]!.ms);
  const [now, setNow] = useState(() => Date.now());
  const wallRef = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);

  // What happened before the page connected: read once per page, the first time the 动态 tab
  // is open while the connection is up and the sessions are in (the sessions say which
  // conversations to read). The read is cut at the page's first hello.
  const sessionsLoaded = stores.bots((state) => state.sessionsLoaded);
  const reading = useRef(false);
  /** How many times a read that got nothing (every conversation refused) has been tried again. */
  const [backfillTry, setBackfillTry] = useState(0);
  useEffect(() => {
    if (connection.status !== "connected") {
      // A new connection starts the count over.
      if (backfillTry !== 0) {
        setBackfillTry(0);
      }
      return;
    }
    if (
      !sessionsLoaded ||
      reading.current ||
      stores.activity.backfilled() ||
      backfillTry > BACKFILL_RETRY_MS.length
    ) {
      return;
    }
    reading.current = true;
    let timer: number | undefined;
    let left = false;
    void backfillActivity(stores, connection.request, stores.activity.firstConnectAt())
      // The flag comes back first: a retry that fires at once must find the read closed.
      .finally(() => {
        reading.current = false;
      })
      .then((result) => {
        if (left) {
          return;
        }
        // Every conversation refused is not 「nothing happened before the connection」: asked
        // again, later, a few times. Nothing else re-runs this effect while the connection
        // stays up, so one burst of refusals right after the hello meant the history chip never
        // appeared (review 2026-12-23).
        const refusedAll = result.sessions > 0 && result.failed === result.sessions;
        const wait = BACKFILL_RETRY_MS[backfillTry];
        if (refusedAll && wait !== undefined) {
          timer = window.setTimeout(() => setBackfillTry((value) => value + 1), wait);
        }
      })
      .catch(() => undefined);
    return () => {
      left = true;
      window.clearTimeout(timer);
    };
  }, [connection.status, connection.request, sessionsLoaded, stores, backfillTry]);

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
  // What the transcripts gave back (the 「含连接前的记录」 of the header).
  const historyCount = stores.activity.backfillCount();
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
  const cards = useBoardCards(now).filter(
    (card) => current.bot === "*" || card.botId === current.bot,
  );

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

  // A tap on a diary card opens its details: the column where there is one, the drawer on the
  // phone and the narrow layout (a second tap on the open card closes them).
  const pickCard = (card: DiaryCard) => {
    const picking = card.id !== current.item;
    set({ item: picking ? card.id : null });
    if (picking && drawerLayout) {
      shell.openInspector();
    }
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
        {historyCount > 0 ? (
          <span className="activity-since is-history" data-testid="activity-history">
            {t("activity.withHistory")}
          </span>
        ) : null}
        {ownControls ? <ActivityViewSwitch view={current.view} /> : null}
        {/* Only the wall's scroll and the timeline's clock can be paused; the diary and the board
            have neither. */}
        {current.view === "board" || current.view === "diary" ? null : (
          <button
            type="button"
            className="activity-pause"
            aria-pressed={paused}
            data-testid="activity-pause"
            onClick={() => setPaused((value) => !value)}
          >
            {paused ? t("activity.paused") : t("activity.pause")}
          </button>
        )}
      </header>

      {ownControls ? (
        <ActivityFilters bots={bots} current={current} categories={current.view === "wall"} />
      ) : null}

      {current.view === "diary" ? (
        <DiaryStream
          entries={entries}
          botFilter={current.bot}
          botNameOf={botNameOf}
          picked={current.item}
          onPick={pickCard}
        />
      ) : current.view === "board" ? (
        <ActivityBoard
          cards={cards}
          bots={bots}
          botFilter={current.bot}
          now={now}
          loaded={sessionsLoaded}
        />
      ) : current.view === "wall" ? (
        <>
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

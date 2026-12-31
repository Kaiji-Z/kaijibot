import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hasDetailsColumn, hasSelectorColumn } from "../../app/breakpoints.ts";
import { pageHasOwnHeading } from "../../app/panes.tsx";
import { appRouter } from "../../app/router.ts";
import { useShell } from "../../app/shell-context.tsx";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useLayout } from "../../app/useLayout.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { ActivityBoard, useBoardCards } from "./ActivityBoard.tsx";
import { ActivityFilters, ActivityViewSwitch, useActivityControls } from "./ActivityNav.tsx";
import { activityStorage, markSeen, readAway } from "./away.ts";
import { backfillActivity } from "./backfill.ts";
import { laneRunsOf, wallRowsOf, type LaneRun, type WallRow } from "./derive.ts";
import { awaySummaryOf, diaryCardsOf, type DiaryCard, type DiaryPill } from "./diary.ts";
import { DiaryStream, type DiaryEmpty } from "./DiaryStream.tsx";

// The 动态 page (spec §5.8) has four views over the rolling buffer (spec §14.3). The diary — the
// default on every screen size since 2026-12-30 (D1) — is one card per thing that happened. The
// board — the default from 2026-12-22 until that decision — puts every conversation that did
// something in the wall's day in the column of where it stands. The event wall lists one row per
// edge (time, bot, verb, object, duration, outcome); the swim-lane timeline lays one bar per run
// per bot lane, subagent runs nested inside. The view and the filters live in the address (activity-params.ts): the
// selector column writes it from 960 px, the page's own header writes it on the phone and the
// narrow layout — and there the header names the page too, 动态 with the date (D3; from 960 px
// the topbar's tab title stands in). 暂停滚动 (stops the wall's auto-scroll and freezes the
// timeline clock) stays in the header; 「从 hh:mm 连接起」 is the footer's small print (D3), with
// the line that says the gateway is away.
//
// The diary's head (D3): the now line of pills (DiaryStream) and, back after more than half an
// hour away, one line of what was done since — read off the cards that began after the page was
// last seen, the gateway's own turns left out. The three empties have their own words: a quiet
// day (the stream), records that could not be read (a line with a retry), a lost gateway (the
// footer).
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

/** What became of the history read; the page's words for it hang on this. */
type ReadState = "idle" | "reading" | "done" | "failed";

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
  const { t, locale } = useI18n();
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
  const [readState, setReadState] = useState<ReadState>("idle");
  /** Bumped by the retry button: the read runs again even when the count is already at zero. */
  const [retryToken, setRetryToken] = useState(0);
  // The page names itself only where the topbar shows no tab title (D3).
  const ownTitle = pageHasOwnHeading("activity", layout);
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
      setReadState("idle");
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
    setReadState("reading");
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
        setReadState(result.sessions > 0 && result.failed === result.sessions ? "failed" : "done");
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
      .catch(() => {
        if (!left) {
          setReadState("failed");
        }
      });
    return () => {
      left = true;
      window.clearTimeout(timer);
    };
  }, [connection.status, connection.request, sessionsLoaded, stores, backfillTry, retryToken]);

  // 「你不在的这段时间」 (D3): read once when the page opens — more than half an hour since it
  // was last seen — and bounded by this visit's start, so what arrives now is not counted. The
  // moment is written when the page is left (hidden or closed) and when it opens (a reload a
  // moment later is no absence).
  const [away] = useState(() => readAway(activityStorage(), Date.now()));
  const [visitAt] = useState(() => Date.now());
  useEffect(() => {
    markSeen(activityStorage(), Date.now());
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        markSeen(activityStorage(), Date.now());
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      markSeen(activityStorage(), Date.now());
    };
  }, []);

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
  const connected = connection.status === "connected";
  // The read is done when this visit's read said so, or an earlier one already put history in.
  const readDone = readState === "done" || stores.activity.backfilled();
  const readFailed = readState === "failed";
  const retryRead = () => {
    setBackfillTry(0);
    setRetryToken((value) => value + 1);
  };
  // Which empty the diary's stream is (D3): nothing while the gateway is away (the footer says
  // it) or when the read failed (its own line does); reading, until the read is done; a quiet
  // day, once it is.
  const diaryEmpty: DiaryEmpty | null = !connected
    ? null
    : readFailed
      ? null
      : readDone
        ? "quiet"
        : "reading";
  const diaryDate = new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" }).format(now);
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
  // The now line's pill narrows the diary; a second tap on the open pill lets go of it.
  const pickStamp = (stamp: DiaryPill | "*") => set({ stamp });

  // A bar has always opened its run's conversation; the details column lists the runs of the
  // window for anyone who wants to read one first.
  const openRun = (run: LaneRun) => {
    if (!run.botId) {
      return;
    }
    appRouter.navigate("bot", { id: run.botId, session: run.sessionKey });
  };

  // What was done while away (D3): the diary's cards under the bot filter, since the page was
  // last seen and before this visit began.
  const diaryCards = away
    ? diaryCardsOf(entries).filter((card) => current.bot === "*" || card.botId === current.bot)
    : [];
  const dayText = away ? awaySummaryOf(diaryCards, away.since, visitAt) : null;

  return (
    <section className="activity-page" data-testid="activity-page">
      <header className="activity-header">
        {ownTitle ? (
          <div className="activity-titlebar">
            <h1 className="activity-title">{t("nav.activity")}</h1>
            <span className="activity-date" data-testid="activity-date">
              {diaryDate}
            </span>
          </div>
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

      {/* The history could not be read: said once, over every view, with the way to try again */}
      {readFailed ? (
        <p className="activity-note is-failed" data-testid="activity-read-failed">
          <span>{t("activity.readFailed")}</span>
          <button type="button" className="btn" data-testid="activity-retry" onClick={retryRead}>
            {t("activity.retry")}
          </button>
        </p>
      ) : null}

      {current.view === "diary" && away && dayText ? (
        <p className="activity-away" data-testid="activity-away">
          {dayText.done + dayText.failed > 0
            ? t("activity.away", {
                duration: formatDuration(away.awayMs, t),
                done: String(dayText.done),
                failed: String(dayText.failed),
              })
            : t("activity.awayNothing", { duration: formatDuration(away.awayMs, t) })}
        </p>
      ) : null}

      {current.view === "diary" ? (
        <DiaryStream
          entries={entries}
          botFilter={current.bot}
          stamp={current.stamp}
          empty={diaryEmpty}
          botNameOf={botNameOf}
          picked={current.item}
          onPick={pickCard}
          onStamp={pickStamp}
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

      <footer className="activity-footer" data-testid="activity-footer">
        <span className="activity-since" data-testid="activity-since">
          {t("activity.since", { time: hhmm(connectAtMs) })}
        </span>
        {historyCount > 0 ? (
          <span className="activity-since is-history" data-testid="activity-history">
            {t("activity.withHistory")}
          </span>
        ) : null}
        {connected ? null : (
          <span className="activity-since is-offline" data-testid="activity-offline">
            {t("activity.offline")}
          </span>
        )}
      </footer>
    </section>
  );
}

import { useState, useSyncExternalStore } from "react";
import { NavEmpty, NavRow } from "../../app/pane-nav.tsx";
import { appRouter } from "../../app/router.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { categoryLabelKey, WALL_CATEGORIES } from "./activity-params.ts";
import { useBoardCards } from "./ActivityBoard.tsx";
import { useActivityControls } from "./ActivityNav.tsx";
import { BOARD_COLUMNS, BOARD_COLUMN_KEY, columnCount } from "./board.ts";
import {
  laneRunsOf,
  wallRowsOf,
  type LaneRun,
  type WallCategory,
  type WallOutcome,
  type WallRow,
} from "./derive.ts";
import { diaryCardsOf, type DiaryCard, type DiaryStamp } from "./diary.ts";

// The 动态 tab's details column (spec §14.3). On the diary: the picked card — the result, why,
// the steps (folded until asked for) and the run's parameters last (D2); nothing picked: how many
// cards of each stamp the buffer holds. On the board: how full each column is under the bot
// filter, and how much of it came from before the connection. On the wall: the picked row — its
// arguments, its result, the run it belongs to — and a way into that conversation; nothing
// picked: how many events of each kind the buffer holds under the bot filter. On the timeline:
// the runs of the buffer to pick from, and the picked run's steps. What is picked is the
// address's.

/** Longer text is cut here; arguments and replies are read in full well before that. */
const TEXT_CAP = 4000;

/** How many runs the timeline's details column lists (newest first). */
const RUN_LIST = 12;

const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const two = (value: number): string => String(value).padStart(2, "0");

function clock(ms: number): string {
  const at = new Date(ms);
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

function cut(text: string): string {
  return text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}\n…` : text;
}

const STAMP_KEY: Record<DiaryStamp, string> = {
  done: "activity.diaryStampDone",
  waiting: "activity.diaryStampWaiting",
  failed: "activity.diaryStampFailed",
  running: "activity.diaryStampRunning",
};

const OUTCOME_KEY: Record<WallOutcome, string> = {
  running: "activity.outcomeRunning",
  done: "activity.outcomeDone",
  failed: "activity.outcomeFailed",
  stopped: "activity.outcomeStopped",
};

type FieldRow = { key: string; value: string; mono?: boolean };

function Fields({ rows }: { rows: readonly FieldRow[] }) {
  const { t } = useI18n();
  return (
    <dl className="inspector__rows">
      {rows.map((row) => (
        <div className="inspector__row" key={row.key}>
          <dt>{t(row.key)}</dt>
          <dd className={row.mono ? "inspector__mono" : undefined}>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Into the conversation this event or run belongs to (a frame without a session has none). */
function OpenChat({ botId, sessionKey }: { botId: string | null; sessionKey: string }) {
  const { t } = useI18n();
  if (!botId || !sessionKey) {
    return null;
  }
  return (
    <button
      type="button"
      className="btn"
      data-testid="inspector-activity-open"
      onClick={() => appRouter.navigate("bot", { id: botId, session: sessionKey })}
    >
      {t("insp.openChat")}
    </button>
  );
}

function RowInspector({ row, botNameOf }: { row: WallRow; botNameOf: BotNameOf }) {
  const { t } = useI18n();
  const rows: FieldRow[] = [
    { key: "insp.activityTime", value: clock(row.at) },
    { key: "insp.activityBot", value: botNameOf(row.botId), mono: false },
    { key: "insp.activityCategory", value: t(categoryLabelKey(row.category)), mono: false },
    { key: "insp.activityOutcome", value: t(OUTCOME_KEY[row.outcome]), mono: false },
  ];
  if (row.durationMs !== undefined) {
    rows.push({
      key: "insp.activityDuration",
      value: formatDuration(row.durationMs, t),
      mono: false,
    });
  }
  if (row.toolName) {
    rows.push({ key: "insp.activityTool", value: row.toolName });
  }
  if (row.runId) {
    rows.push({ key: "insp.activityRun", value: row.runId });
  }
  if (row.sessionKey) {
    rows.push({ key: "insp.activitySession", value: row.sessionKey });
  }
  return (
    <div className="inspector" data-testid="inspector-activity" data-kind="row">
      <h2 className="inspector__title">
        {t(row.verbKey)}
        {row.object ? ` · ${row.object}` : ""}
      </h2>
      <Fields rows={rows} />
      {row.args ? (
        <>
          <h3 className="inspector__subtitle">{t("insp.activityArgs")}</h3>
          <pre className="inspector__pre" data-testid="inspector-activity-args">
            {cut(JSON.stringify(row.args, null, 2))}
          </pre>
        </>
      ) : null}
      {row.text ? (
        <>
          <h3 className="inspector__subtitle">{t("insp.activityText")}</h3>
          <pre className="inspector__pre" data-testid="inspector-activity-text">
            {cut(row.text)}
          </pre>
        </>
      ) : null}
      <OpenChat botId={row.botId} sessionKey={row.sessionKey} />
    </div>
  );
}

function RunInspector({
  run,
  rows,
  botNameOf,
  now,
  onBack,
}: {
  run: LaneRun;
  rows: readonly WallRow[];
  botNameOf: BotNameOf;
  now: number;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const end = run.endMs ?? now;
  const steps = rows.filter((row) => row.runId === run.runId);
  return (
    <div className="inspector" data-testid="inspector-activity" data-kind="run">
      <h2 className="inspector__title">
        {botNameOf(run.botId)} · {t(`activity.lane${cap(run.state)}`)}
      </h2>
      <Fields
        rows={[
          { key: "insp.activityStart", value: clock(run.startMs) },
          {
            key: "insp.activityDuration",
            value: formatDuration(Math.max(0, end - run.startMs), t),
            mono: false,
          },
          { key: "insp.activityRun", value: run.runId },
          { key: "insp.activitySession", value: run.sessionKey },
        ]}
      />
      <h3 className="inspector__subtitle">{t("insp.activitySteps")}</h3>
      {steps.length === 0 ? (
        <p className="inspector__note">{t("insp.activityNoSteps")}</p>
      ) : (
        <ul className="inspector__list" data-testid="inspector-activity-steps">
          {steps.map((step) => (
            <li key={step.id}>
              <span>
                {t(step.verbKey)}
                {step.object ? ` · ${step.object}` : ""}
              </span>
              <span className="inspector__muted">
                {step.durationMs !== undefined ? `${formatDuration(step.durationMs, t)} · ` : ""}
                {t(OUTCOME_KEY[step.outcome])}
              </span>
            </li>
          ))}
        </ul>
      )}
      <OpenChat botId={run.botId} sessionKey={run.sessionKey} />
      {/* The timeline's bars open conversations; this is the way back to the list of runs. */}
      <button
        type="button"
        className="btn inspector__back"
        data-testid="inspector-activity-back"
        onClick={onBack}
      >
        {t("insp.backToList")}
      </button>
    </div>
  );
}

type BotNameOf = (id: string | null) => string;

/** A diary card's details: the result, why, the steps (a tool row's arguments folded inside its
 *  row), and the run's parameters last. */
function DiaryInspector({ card, botNameOf }: { card: DiaryCard; botNameOf: BotNameOf }) {
  const { t } = useI18n();
  const [showSteps, setShowSteps] = useState(false);
  const toolSteps = card.steps.filter((step) => step.kind === "tool").length;
  const ended = card.endMs ?? null;
  const rows: FieldRow[] = [{ key: "insp.activityStart", value: clock(card.startMs) }];
  if (ended !== null) {
    rows.push({
      key: "insp.activityDuration",
      value: formatDuration(Math.max(0, ended - card.startMs), t),
      mono: false,
    });
  }
  rows.push(
    { key: "insp.activityRun", value: card.id },
    { key: "insp.activitySession", value: card.sessionKey },
  );
  return (
    <div className="inspector" data-testid="inspector-activity" data-kind="diary">
      <h2 className="inspector__title">
        {t(STAMP_KEY[card.stamp])} · {botNameOf(card.botId)}
      </h2>
      <h3 className="inspector__subtitle">{t("insp.activityDiaryResult")}</h3>
      <p className="inspector__text" data-testid="inspector-diary-result">
        {card.result}
      </p>
      <h3 className="inspector__subtitle">{t("insp.activityDiaryWhy")}</h3>
      {card.why ? (
        <p className="inspector__text" data-testid="inspector-diary-why">
          {card.why}
        </p>
      ) : (
        <p className="inspector__note">{t("insp.activityDiaryNoWhy")}</p>
      )}
      <h3 className="inspector__subtitle">{t("insp.activitySteps")}</h3>
      {card.steps.length === 0 ? (
        <p className="inspector__note">{t("insp.activityDiaryNoSteps")}</p>
      ) : (
        <>
          {/* The steps are folded until asked for: the three lines are the card, the steps are
              the look behind them. */}
          <button
            type="button"
            className="btn"
            data-testid="inspector-diary-toggle"
            aria-expanded={showSteps}
            onClick={() => setShowSteps((value) => !value)}
          >
            {showSteps
              ? t("insp.activityDiaryHideSteps")
              : t("insp.activityDiaryShowSteps", { n: String(toolSteps) })}
          </button>
          {showSteps ? (
            <ul className="inspector__list" data-testid="inspector-diary-steps">
              {card.steps.map((step, index) => (
                <li
                  key={`${step.at}:${index}`}
                  className="inspector-diary-step"
                  data-testid="inspector-diary-step"
                >
                  <span>
                    {step.kind === "tool"
                      ? `${t(step.verbKey ?? "activity.verbOther")}${step.object ? ` · ${step.object}` : ""}`
                      : t(step.kind === "reply" ? "activity.verbReply" : "activity.verbError")}
                  </span>
                  <span className="inspector__muted">
                    {clock(step.at)}
                    {step.durationMs !== undefined
                      ? ` · ${formatDuration(step.durationMs, t)}`
                      : ""}
                    {step.outcome ? ` · ${t(OUTCOME_KEY[step.outcome])}` : ""}
                  </span>
                  {step.args ? (
                    <details className="inspector__details">
                      <summary>{t("insp.activityArgs")}</summary>
                      <pre className="inspector__pre">
                        {cut(JSON.stringify(step.args, null, 2))}
                      </pre>
                    </details>
                  ) : null}
                  {step.text ? <pre className="inspector__pre">{cut(step.text)}</pre> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
      <Fields rows={rows} />
      <OpenChat botId={card.botId} sessionKey={card.sessionKey} />
    </div>
  );
}

export function ActivityInspector() {
  const { t } = useI18n();
  const stores = useStores();
  const { current, set, bots } = useActivityControls();
  // The buffer is not a store; its version is what re-renders this column.
  useSyncExternalStore(stores.activity.subscribe, stores.activity.version);
  const now = Date.now();
  const entries = stores.activity.items();
  const botNameOf: BotNameOf = (id) =>
    (id ? bots.find((bot) => bot.id === id)?.name : undefined) || id || "?";
  // Under the bot filter only: a row the category filter hides can still be the picked one.
  const rows = wallRowsOf(entries).filter(
    (row) => current.bot === "*" || row.botId === current.bot,
  );
  // The board's cards open conversations from the page; the column says how full each one is.
  const boardCards = useBoardCards(now).filter(
    (card) => current.bot === "*" || card.botId === current.bot,
  );

  if (current.view === "diary") {
    const cards = diaryCardsOf(entries).filter(
      (card) => current.bot === "*" || card.botId === current.bot,
    );
    const card = current.item ? (cards.find((entry) => entry.id === current.item) ?? null) : null;
    if (card) {
      return <DiaryInspector card={card} botNameOf={botNameOf} />;
    }
    const countOf = (stamp: DiaryStamp): number =>
      cards.filter((entry) => entry.stamp === stamp).length;
    return (
      <div className="inspector" data-testid="inspector-activity" data-kind="diary-list">
        {current.item ? <p className="inspector__note">{t("insp.activityCardGone")}</p> : null}
        <h2 className="inspector__title">{t("activity.viewDiary")}</h2>
        <ul className="inspector__list">
          {(Object.keys(STAMP_KEY) as DiaryStamp[]).map((stamp) => (
            <li key={stamp}>
              <span>{t(STAMP_KEY[stamp])}</span>
              <span className="inspector__muted" data-testid={`inspector-activity-count-${stamp}`}>
                {countOf(stamp)}
              </span>
            </li>
          ))}
        </ul>
        {current.item ? null : <p className="inspector__note">{t("insp.activityPickCard")}</p>}
      </div>
    );
  }

  if (current.view === "board") {
    return (
      <div className="inspector" data-testid="inspector-activity" data-kind="board">
        <h2 className="inspector__title">{t("activity.viewBoard")}</h2>
        <ul className="inspector__list">
          {BOARD_COLUMNS.map((column) => (
            <li key={column}>
              <span>{t(BOARD_COLUMN_KEY[column])}</span>
              <span className="inspector__muted" data-testid={`inspector-activity-count-${column}`}>
                {columnCount(boardCards, column)}
              </span>
            </li>
          ))}
        </ul>
        {stores.activity.backfillCount() > 0 ? (
          <p className="inspector__note" data-testid="inspector-activity-history">
            {t("insp.activityHistory", { n: String(stores.activity.backfillCount()) })}
          </p>
        ) : null}
        <p className="inspector__note">{t("insp.activityPickCard")}</p>
      </div>
    );
  }

  if (current.view === "wall") {
    if (!current.row) {
      const countOf = (category: WallCategory | "*"): number =>
        category === "*" ? rows.length : rows.filter((row) => row.category === category).length;
      return (
        <div className="inspector" data-testid="inspector-activity" data-kind="summary">
          <h2 className="inspector__title">{t("activity.viewWall")}</h2>
          <ul className="inspector__list">
            <li>
              <span>{t("activity.catAll")}</span>
              <span className="inspector__muted">{countOf("*")}</span>
            </li>
            {WALL_CATEGORIES.map((category) => (
              <li key={category}>
                <span>{t(categoryLabelKey(category))}</span>
                <span
                  className="inspector__muted"
                  data-testid={`inspector-activity-count-${category}`}
                >
                  {countOf(category)}
                </span>
              </li>
            ))}
          </ul>
          <p className="inspector__note">{t("insp.activityPickRow")}</p>
        </div>
      );
    }
    const row = rows.find((entry) => entry.id === current.row);
    if (!row) {
      return (
        <div className="inspector" data-testid="inspector-activity" data-kind="gone">
          <p className="inspector__note">{t("insp.activityRowGone")}</p>
        </div>
      );
    }
    return <RowInspector row={row} botNameOf={botNameOf} />;
  }

  const runs = laneRunsOf(entries, now)
    .filter((run) => current.bot === "*" || run.botId === current.bot)
    .toSorted((a, b) => b.startMs - a.startMs)
    .slice(0, RUN_LIST);
  const run = current.run ? (runs.find((entry) => entry.runId === current.run) ?? null) : null;
  if (run) {
    return (
      <RunInspector
        run={run}
        rows={rows}
        botNameOf={botNameOf}
        now={now}
        onBack={() => set({ run: null })}
      />
    );
  }
  return (
    <div className="inspector" data-testid="inspector-activity" data-kind="run-list">
      <h2 className="inspector__title">{t("activity.viewTimeline")}</h2>
      <h3 className="inspector__subtitle">{t("insp.activityRuns")}</h3>
      {runs.length === 0 ? (
        <NavEmpty>{t("insp.activityNoRuns")}</NavEmpty>
      ) : (
        <div className="pane-nav">
          {runs.map((entry) => (
            <NavRow
              key={entry.runId}
              testId={`inspector-activity-run-${entry.runId}`}
              active={entry.runId === current.run}
              onPick={() => set({ run: entry.runId })}
              tile={botNameOf(entry.botId).slice(0, 1).toUpperCase()}
              name={`${botNameOf(entry.botId)} · ${t(`activity.lane${cap(entry.state)}`)}`}
              line={`${clock(entry.startMs)} · ${formatDuration(
                Math.max(0, (entry.endMs ?? now) - entry.startMs),
                t,
              )}`}
            />
          ))}
        </div>
      )}
      <p className="inspector__note">{t("insp.activityPickRun")}</p>
    </div>
  );
}

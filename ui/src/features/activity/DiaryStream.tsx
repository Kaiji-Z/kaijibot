import { appRouter } from "../../app/router.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import { REASON_LABEL_KEY } from "../../domain/run-reason.ts";
import { useI18n } from "../../i18n/index.ts";
import type { ActivityEntry } from "../../state/activityBuffer.ts";
import {
  diaryCardsOf,
  nowPillsOf,
  type DiaryCard,
  type DiaryPill,
  type DiaryStamp,
} from "./diary.ts";

// The diary (D1–D3; .goal/SPEC-needs-you-activity.md §3): the 动态 page's default view on every
// screen size since 2026-12-30 (operator), one card per thing that happened, read from the same
// rolling buffer as the board, the wall and the timeline. Over the cards the now line (D3): one
// row of pills — 在做, 等你, 出错了, 做完 — that scrolls sideways and narrows the stream to one
// kind on a tap (the address says which, `?stamp=`); a run still working is a card there alone.
// A card is a run, as diary.ts folds it: a stamp over it, then three lines: the result (the
// reply's first line), why (the user's words, or the reason the gateway started it) and what it
// touched and how long. A tap opens its details: the details column on the wide layout, a sheet
// from 960 px, the drawer below; what is open is the address's (`?item=`). A card that waits
// for the user links to 「需要你」 too, where it is answered.

const STAMP_KEY: Record<DiaryStamp, string> = {
  done: "activity.diaryStampDone",
  waiting: "activity.diaryStampWaiting",
  failed: "activity.diaryStampFailed",
  running: "activity.diaryStampRunning",
};

/** The now line's pills, in the board's order: 进行中, 等你, 出错了, 已完成. */
const PILLS: ReadonlyArray<{ stamp: DiaryPill; key: string }> = [
  { stamp: "running", key: "activity.pillRunning" },
  { stamp: "waiting", key: "activity.pillWaiting" },
  { stamp: "failed", key: "activity.pillFailed" },
  { stamp: "done", key: "activity.pillDone" },
];

/** What an empty stream says (the page knows which empty it is). */
export type DiaryEmpty = "quiet" | "reading";

function hhmm(ms: number): string {
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** The card's third line: what its calls touched (a few), and how many more in all. */
function touchedText(
  card: DiaryCard,
  t: (key: string, params?: Record<string, string>) => string,
): string {
  if (card.toolCount === 0) {
    return t("activity.diaryTouchedNothing");
  }
  const things = card.touched.join(" · ");
  const more = card.toolCount - card.touched.length;
  return more > 0
    ? t("activity.diaryTouchedMore", { things, n: String(more) })
    : t("activity.diaryTouched", { things });
}

function DiaryCardView({
  card,
  botName,
  picked,
  onPick,
}: {
  card: DiaryCard;
  botName: string;
  picked: boolean;
  onPick: () => void;
}) {
  const { t } = useI18n();
  const took = card.endMs === null ? null : Math.max(0, card.endMs - card.startMs);
  const result =
    card.stamp === "running" && card.doing
      ? t("activity.doingLine", {
          what: `${t(card.doing.verbKey)}${card.doing.object ? ` · ${card.doing.object}` : ""}`,
        })
      : card.result;
  const why = card.why
    ? t("activity.diaryWhy", { text: card.why })
    : card.reason
      ? t("activity.diaryWhyReason", { reason: t(REASON_LABEL_KEY[card.reason]) })
      : null;
  return (
    <article
      className={`diary-card is-${card.stamp}${picked ? " is-active" : ""}`}
      data-testid="diary-card"
      data-stamp={card.stamp}
      data-run-id={card.id}
      role="button"
      tabIndex={0}
      aria-pressed={picked}
      onClick={onPick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPick();
        }
      }}
    >
      <header className="diary-card__head">
        <span className="diary-card__stamp" data-testid="diary-stamp">
          {t(STAMP_KEY[card.stamp])}
        </span>
        <span className="diary-card__bot">{botName}</span>
        <span className="diary-card__time">
          {hhmm(card.startMs)}
          {took !== null ? ` · ${formatDuration(took, t)}` : ""}
        </span>
      </header>
      {result ? <p className="diary-card__result">{result}</p> : null}
      {why ? <p className="diary-card__why">{why}</p> : null}
      {card.stamp === "running" ? null : (
        <p className="diary-card__touched">{touchedText(card, t)}</p>
      )}
      {card.waitingFor ? (
        <a
          className="diary-card__go"
          data-testid="diary-waiting-link"
          href={`${appRouter.location.dir}inbox`}
          onClick={(event) => {
            // The link goes to 「需要你」; the tap is not the card's (which opens the details).
            event.stopPropagation();
            // Intercepted so the SPA navigates instead of reloading (same as the home page).
            event.preventDefault();
            appRouter.navigate("inbox");
          }}
        >
          {t(
            card.waitingFor.kind === "approval"
              ? "activity.diaryGoApprove"
              : "activity.diaryGoAnswer",
          )}
        </a>
      ) : null}
    </article>
  );
}

export function DiaryStream({
  entries,
  botFilter,
  stamp,
  empty,
  botNameOf,
  picked,
  onPick,
  onStamp,
}: {
  entries: readonly ActivityEntry[];
  botFilter: string;
  /** The now line's pill the stream is narrowed to; "*" is every card but the running ones. */
  stamp: DiaryPill | "*";
  /** What an empty stream says; null says nothing (the page's own line does). */
  empty: DiaryEmpty | null;
  botNameOf: (id: string | null) => string;
  /** The card the address names, if any; it is drawn as open. */
  picked: string | null;
  onPick: (card: DiaryCard) => void;
  onStamp: (stamp: DiaryPill | "*") => void;
}) {
  const { t } = useI18n();
  const cards = diaryCardsOf(entries).filter(
    (card) => botFilter === "*" || card.botId === botFilter,
  );
  const shown =
    stamp === "*"
      ? cards.filter((card) => card.stamp !== "running")
      : cards.filter((card) => card.stamp === stamp);
  const pills = nowPillsOf(cards);
  return (
    <div className="activity-diary" data-testid="activity-diary">
      {cards.length > 0 ? (
        <div
          className="activity-now"
          data-testid="activity-now"
          role="group"
          aria-label={t("activity.nowLine")}
        >
          {PILLS.map(({ stamp: kind, key }) => {
            const active = stamp === kind;
            // A kind with nothing in it has no pill (the open one stays, so it can be closed).
            if (pills[kind] === 0 && !active) {
              return null;
            }
            return (
              <button
                key={kind}
                type="button"
                className={`activity-pill is-${kind}${active ? " is-active" : ""}`}
                data-testid={`activity-pill-${kind}`}
                aria-pressed={active}
                onClick={() => onStamp(active ? "*" : kind)}
              >
                <span className="activity-pill__dot" aria-hidden />
                {t(key, { n: String(pills[kind]) })}
              </button>
            );
          })}
        </div>
      ) : null}
      {shown.length === 0 && stamp !== "*" ? (
        <p className="activity-empty">{t("activity.pillEmpty")}</p>
      ) : shown.length === 0 && empty ? (
        <p
          className="activity-empty"
          data-testid={empty === "quiet" ? "activity-diary-empty" : undefined}
        >
          {t(empty === "quiet" ? "activity.diaryEmpty" : "activity.reading")}
        </p>
      ) : null}
      {shown.map((card) => (
        <DiaryCardView
          key={card.id}
          card={card}
          botName={botNameOf(card.botId)}
          picked={card.id === picked}
          onPick={() => onPick(card)}
        />
      ))}
    </div>
  );
}

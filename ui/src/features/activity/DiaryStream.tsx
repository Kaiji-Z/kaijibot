import { appRouter } from "../../app/router.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import { useI18n } from "../../i18n/index.ts";
import type { ActivityEntry } from "../../state/activityBuffer.ts";
import { diaryCardsOf, type DiaryCard, type DiaryStamp } from "./diary.ts";

// The diary (D1, D2; .goal/SPEC-needs-you-activity.md §3): the 动态 page's default view on every
// screen size since 2026-12-30 (operator), one card per thing that happened, read from the same
// rolling buffer as the board, the wall and the timeline. A card is a run, as diary.ts folds it:
// a stamp over it — 替你做了, 在等你, 出错了 — then three lines: the result (the reply's first
// line), why (the user's words, when the buffer has them) and what it touched and how long. A
// tap opens its details: the details column on the wide layout, a sheet from 960 px, the drawer
// below; what is open is the address's (`?item=`). A card that waits for the user links to
// 「需要你」 too, where it is answered. The page head around the cards is D3's.

const STAMP_KEY: Record<DiaryStamp, string> = {
  done: "activity.diaryStampDone",
  waiting: "activity.diaryStampWaiting",
  failed: "activity.diaryStampFailed",
};

function hhmm(ms: number): string {
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** The card's third line: what its calls touched (a few), and how many in all. */
function touchedText(card: DiaryCard, t: (key: string, params?: Record<string, string>) => string) {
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
      <p className="diary-card__result">{card.result}</p>
      {card.why ? (
        <p className="diary-card__why">{t("activity.diaryWhy", { text: card.why })}</p>
      ) : null}
      <p className="diary-card__touched">{touchedText(card, t)}</p>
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
  botNameOf,
  picked,
  onPick,
}: {
  entries: readonly ActivityEntry[];
  botFilter: string;
  botNameOf: (id: string | null) => string;
  /** The card the address names, if any; it is drawn as open. */
  picked: string | null;
  onPick: (card: DiaryCard) => void;
}) {
  const { t } = useI18n();
  const cards = diaryCardsOf(entries).filter(
    (card) => botFilter === "*" || card.botId === botFilter,
  );
  return (
    <div className="activity-diary" data-testid="activity-diary">
      {cards.length === 0 ? <p className="activity-empty">{t("activity.empty")}</p> : null}
      {cards.map((card) => (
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

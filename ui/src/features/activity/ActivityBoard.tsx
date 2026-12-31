import { useMemo, useSyncExternalStore } from "react";
import { appRouter } from "../../app/router.ts";
import { formatRelative } from "../../domain/bot-status.ts";
import { roomSessionKeysOf } from "../../domain/session-list.ts";
import type { Bot } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { useCurrentUiUser } from "../../state/uiUserStore.ts";
import {
  BOARD_COLUMNS,
  BOARD_COLUMN_KEY,
  boardCardsOf,
  COLUMN_CARDS,
  columnCards,
  columnCount,
  type BoardCard,
  type WaitingKind,
} from "./board.ts";
import { laneRunsOf, wallRowsOf } from "./derive.ts";

// The 动态 page's board (operator 2026-12-22: like a kanban — everything at a glance): four
// columns by where each conversation stands, one card per conversation, freshest first. A card
// opens its conversation. The columns reflow with the room the shell leaves: four abreast where
// they fit, two by two, then one under another (CSS, by container width).

const WAITING_KEY: Record<WaitingKind, string> = {
  "approval.exec": "activity.waitApproval",
  "approval.plugin": "activity.waitApproval",
  question: "activity.waitQuestion",
};

/** The board's cards, re-derived whenever a session row, a run, the buffer or the inbox moves. */
export function useBoardCards(now: number): BoardCard[] {
  const stores = useStores();
  const { t } = useI18n();
  const version = useSyncExternalStore(stores.activity.subscribe, stores.activity.version);
  const rows = stores.bots((state) => state.rows);
  const runViews = stores.bots((state) => state.runs);
  const attention = stores.attention((state) => state.items);
  const rooms = stores.coordination((state) => state.rooms);
  const untitledTitle = t("info.untitledSession");
  const currentUser = useCurrentUiUser();
  return useMemo(
    () =>
      boardCardsOf({
        rows,
        runs: laneRunsOf(stores.activity.items(), now),
        runViews,
        wall: wallRowsOf(stores.activity.items()),
        attention,
        roomSessionKeys: roomSessionKeysOf(rooms),
        untitledTitle,
        now,
        user: currentUser,
      }),
    // The buffer is not a store: its version is what says its items changed.
    [rows, runViews, attention, rooms, untitledTitle, now, version, stores, currentUser],
  );
}

export function ActivityBoard({
  cards,
  bots,
  botFilter,
  now,
  loaded,
}: {
  cards: readonly BoardCard[];
  bots: readonly Bot[];
  /** The bot filter as the address has it: `*` shows whose conversation each card is. */
  botFilter: string;
  now: number;
  /** Whether the session list is in; until then the columns say nothing. */
  loaded: boolean;
}) {
  const { t } = useI18n();
  const botNameOf = (id: string | null) =>
    (id ? bots.find((bot) => bot.id === id)?.name : undefined) || id || "?";
  return (
    <div className="activity-board" data-testid="activity-board" data-loaded={String(loaded)}>
      {BOARD_COLUMNS.map((column) => {
        const ofColumn = columnCards(cards, column, COLUMN_CARDS);
        const count = columnCount(cards, column);
        return (
          <section
            key={column}
            className={`activity-col is-${column}`}
            data-testid="activity-column"
            data-column={column}
            aria-label={t(BOARD_COLUMN_KEY[column])}
          >
            <header className="activity-col__head">
              <span className="activity-col__dot" aria-hidden />
              <h2 className="activity-col__name">{t(BOARD_COLUMN_KEY[column])}</h2>
              <span className="activity-col__count" data-testid="activity-col-count">
                {count}
              </span>
            </header>
            <div className="activity-col__body">
              {!loaded ? (
                <p className="activity-col__empty">{t("activity.boardLoading")}</p>
              ) : ofColumn.length === 0 ? (
                <p className="activity-col__empty">{t("activity.colEmpty")}</p>
              ) : (
                ofColumn.map((card) => (
                  <BoardCardView
                    key={card.key}
                    card={card}
                    botName={botNameOf(card.botId)}
                    showBot={botFilter === "*"}
                    now={now}
                  />
                ))
              )}
              {count > ofColumn.length ? (
                <p className="activity-col__more" data-testid="activity-col-more">
                  +{count - ofColumn.length}
                </p>
              ) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function BoardCardView({
  card,
  botName,
  showBot,
  now,
}: {
  card: BoardCard;
  botName: string;
  showBot: boolean;
  now: number;
}) {
  const { t } = useI18n();
  const line = card.waitingKind
    ? t(WAITING_KEY[card.waitingKind])
    : card.verbKey
      ? `${t(card.verbKey)}${card.object ? ` · ${card.object}` : ""}`
      : "";
  const meta = [showBot ? botName : null, formatRelative(card.updatedAt, now, t)]
    .filter((part) => part !== null && part !== "")
    .join(" · ");
  const body = (
    <>
      {showBot ? (
        <span className="activity-row__bot activity-card__bot" aria-hidden>
          {botName.slice(0, 1).toUpperCase()}
        </span>
      ) : null}
      <span className="activity-card__body">
        <span className="activity-card__title">
          <span className="activity-card__name">{card.title}</span>
          {card.subtask ? (
            <span className="activity-card__mark">{t("activity.cardSubtask")}</span>
          ) : null}
          {card.stopped ? (
            <span className="activity-card__mark is-stopped">{t("activity.cardStopped")}</span>
          ) : null}
        </span>
        {line ? <span className="activity-card__line">{line}</span> : null}
        <span className="activity-card__meta">{meta}</span>
      </span>
    </>
  );
  // A conversation the address can open is a button; one with no bot to visit only shows.
  const { botId } = card;
  if (!botId) {
    return (
      <div
        className="activity-card"
        data-testid="activity-card"
        data-column={card.column}
        data-session={card.key}
      >
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="activity-card"
      data-testid="activity-card"
      data-column={card.column}
      data-session={card.key}
      onClick={() => appRouter.navigate("bot", { id: botId, session: card.key })}
    >
      {body}
    </button>
  );
}

import { Bell, Hash, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { appRouter, type Location } from "../../app/router.ts";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import type { StepTranslator } from "../../domain/run-steps.ts";
import { stepLineText } from "../../domain/step-text.ts";
import type { Bot, BotStatus } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/agents.ts";
import { abortChat } from "../../rpc/chat.ts";
import { useStores } from "../../state/stores-context.tsx";
import { deriveBotEntries, previewLine, type BotEntry } from "../home/HomePage.tsx";
import { NewRoomDrawer } from "../room/RoomDrawers.tsx";

// The 对话 tab's selector (spec §14.3): every bot and every room as a first-class row in the
// left column, each one click from its conversation. Status comes from deriveBotStatus (§4.4),
// the same derivation the home cards use — the row never keeps a state of its own.

export function ConversationNav({ route }: { route: Location }) {
  const { t } = useI18n();
  return (
    <div className="conv-nav" data-testid="conv-nav">
      <div className="conv-nav__head">
        <span className="conv-nav__title">{t("nav.home")}</span>
        <NewRoomButton />
      </div>
      <ConversationList route={route} />
    </div>
  );
}

/** The list itself: the 需要你 line, every bot, every room (spec §14.3). The 对话 tab's landing
 *  page on the phone and the narrow layout is exactly this (spec §14.2) — the same rows, the
 *  same active marks, without the column's head. */
/** Past this many bots the list grows a search field (spec §14.3: 多于 8 个时的搜索, S4). */
const SEARCH_THRESHOLD = 8;

export function ConversationList({ route }: { route: Location }) {
  const { t } = useI18n();
  const stores = useStores();
  const bots = stores.bots();
  const attention = stores.attention((state) => state.items);
  const coordination = stores.coordination((state) => state);
  const connection = useGatewayConnection();
  const [query, setQuery] = useState("");

  const entries = deriveBotEntries(
    { bots: bots.bots, rows: bots.rows, runs: bots.runs, attention },
    Date.now(),
  );
  const searchable = bots.bots.length > SEARCH_THRESHOLD;
  const q = query.trim().toLowerCase();
  const visibleEntries =
    searchable && q
      ? entries.filter(
          (entry) =>
            entry.bot.name.toLowerCase().includes(q) || entry.bot.id.toLowerCase().includes(q),
        )
      : entries;
  const openCount = attention.filter((entry) => entry.status === "open").length;
  const coordinatorId = coordination.coordinatorAgentId ?? bots.defaultBotId;
  const openBot = route.route === "bot" ? (route.params.id ?? "") : "";
  const openRoom = route.route === "room" ? (route.params.id ?? "") : "";

  return (
    <>
      {openCount > 0 ? (
        <a
          className="conv-nav__needs"
          href={`${appRouter.location.dir}inbox`}
          data-testid="conv-needs-you"
          onClick={(event) => {
            event.preventDefault();
            appRouter.navigate("inbox");
          }}
        >
          <Bell aria-hidden="true" />
          <span>{t("nav.inbox")}</span>
          <b>{Math.min(openCount, 99)}</b>
        </a>
      ) : null}
      {!bots.agentsLoaded ? (
        <div className="conv-nav__skeleton" aria-hidden>
          <span />
          <span />
        </div>
      ) : (
        <div className="conv-nav__section" data-testid="conv-bots">
          <span className="conv-nav__section-title">{t("conv.bots")}</span>
          {searchable ? (
            <input
              type="search"
              className="conv-nav__search"
              placeholder={t("conv.searchBots")}
              aria-label={t("conv.searchBots")}
              data-testid="conv-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          ) : null}
          {searchable && q && visibleEntries.length === 0 ? (
            <p className="conv-nav__empty">{t("conv.searchNone")}</p>
          ) : null}
          {visibleEntries.map((entry) => (
            <BotRow
              key={entry.bot.id}
              entry={entry}
              active={entry.bot.id === openBot}
              isCoordinator={entry.bot.id === coordinatorId}
              request={connection.request}
            />
          ))}
        </div>
      )}
      <div className="conv-nav__section" data-testid="conv-rooms">
        <span className="conv-nav__section-title">{t("nav.rooms")}</span>
        {coordination.rooms.map((room) => (
          <a
            key={room.id}
            className={`conv-row conv-row--room conv-row__main${room.id === openRoom ? " is-active" : ""}`}
            href={`${appRouter.location.dir}room?id=${encodeURIComponent(room.id)}`}
            aria-current={room.id === openRoom ? "page" : undefined}
            data-testid={`conv-room-${room.id}`}
            onClick={(event) => {
              event.preventDefault();
              appRouter.navigate("room", { id: room.id });
            }}
          >
            {/* The same 32 px tile the bot rows have, so the names line up; a room is not a
                face. Its members are in the details column and on the room page. */}
            <span className="conv-row__avatar conv-row__avatar--room" aria-hidden>
              <Hash />
            </span>
            <span className="conv-row__body">
              <span className="conv-row__name">{room.name}</span>
              <span className="conv-row__step">
                {t("room.count", { count: String(room.memberAgentIds.length) })}
              </span>
            </span>
          </a>
        ))}
        {coordination.rooms.length === 0 ? (
          <p className="conv-nav__empty">{t("room.empty")}</p>
        ) : null}
      </div>
    </>
  );
}

/** The ＋ that opens the new-room drawer; the column's head has it, and so does the landing
 *  page's header on the phone and the narrow layout. */
export function NewRoomButton() {
  const { t } = useI18n();
  const stores = useStores();
  const bots = stores.bots();
  const connection = useGatewayConnection();
  const [creating, setCreating] = useState(false);
  const botChoices = bots.bots.map((entry) => ({ id: entry.id, name: entry.name || entry.id }));
  return (
    <>
      <button
        type="button"
        className="btn btn--icon conv-nav__add"
        aria-label={t("room.new")}
        title={t("room.new")}
        data-testid="conv-new-room"
        onClick={() => setCreating(true)}
      >
        <Plus aria-hidden="true" />
      </button>
      <NewRoomDrawer
        open={creating}
        onOpenChange={setCreating}
        request={connection.request}
        botChoices={botChoices}
        onCreated={(room) => {
          setCreating(false);
          appRouter.navigate("room", { id: room.id });
        }}
      />
    </>
  );
}

function BotRow({
  entry,
  active,
  isCoordinator,
  request,
}: {
  entry: BotEntry;
  active: boolean;
  isCoordinator: boolean;
  request: GatewayRequest;
}) {
  const { t } = useI18n();
  const { bot, status } = entry;
  const working = status.state === "working";
  // Stop is two taps, like the step bar's: 停止 arms it, a second tap stops, anything else disarms.
  const [armed, setArmed] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<string | null>(null);
  useEffect(() => {
    if (!working) {
      setArmed(false);
    }
  }, [working]);
  const stop = async () => {
    setStopping(true);
    setStopError(null);
    try {
      await abortChat(request, {
        sessionKey: status.sessionKey ?? `agent:${bot.id}:main`,
        runId: status.runId,
      });
    } catch (error) {
      // The gateway's message alone — not the name of its error class.
      setStopError(error instanceof Error ? error.message : String(error).slice(0, 200));
    } finally {
      // Unarmed either way: a refused stop is said under the row, and stopping is two taps again.
      setStopping(false);
      setArmed(false);
    }
  };
  const sessionsLoaded = useStores().bots((state) => state.sessionsLoaded);
  const line = statusLine(status, sessionsLoaded, t);
  return (
    <div
      className={`conv-row conv-row--bot is-${status.state}${active ? " is-active" : ""}`}
      data-nav-bot={bot.id}
    >
      {/* The href is the fallback; the click intercepts it — a bare anchor would reload the SPA. */}
      <a
        className="conv-row__main"
        href={`${appRouter.location.dir}bot?id=${encodeURIComponent(bot.id)}`}
        aria-current={active ? "page" : undefined}
        data-testid={`conv-bot-${bot.id}`}
        onClick={(event) => {
          event.preventDefault();
          appRouter.navigate("bot", { id: bot.id });
        }}
      >
        <Avatar bot={bot} />
        <span className="conv-row__body">
          <span className="conv-row__name">
            <span className="conv-row__name-text">{bot.name}</span>
            {isCoordinator ? (
              <span className="conv-row__mark" data-testid="conv-coordinator-mark">
                {t("home.coordinatorMark")}
              </span>
            ) : null}
            {bot.isDefault ? <span className="conv-row__mark">{t("home.defaultMark")}</span> : null}
          </span>
          <span className="conv-row__step" data-testid={`conv-step-${bot.id}`}>
            {line}
          </span>
        </span>
        <span className="conv-row__state" data-state={status.state} data-testid="conv-state">
          <span className="conv-row__dot" aria-hidden />
          {t(`bot.state.${status.state}`)}
        </span>
      </a>
      {working ? (
        <button
          type="button"
          className={`conv-row__stop${armed ? " is-armed" : ""}`}
          aria-pressed={armed}
          data-testid="conv-stop"
          disabled={stopping}
          onClick={() => {
            if (armed) {
              void stop();
            } else {
              setArmed(true);
            }
          }}
          onBlur={() => setArmed(false)}
        >
          {armed ? t("run.stopAsk") : t("action.stop")}
        </button>
      ) : null}
      {stopError ? (
        <p className="conv-row__error" role="alert">
          {t("home.stopFailed", { error: stopError })}
        </p>
      ) : null}
    </div>
  );
}

function Avatar({ bot }: { bot: Bot }) {
  if (bot.avatarUrl) {
    return (
      <span className="conv-row__avatar" aria-hidden>
        <img src={bot.avatarUrl} alt="" />
      </span>
    );
  }
  return (
    <span className="conv-row__avatar" aria-hidden>
      {bot.emoji ?? bot.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** The row's second line: what it is doing now, when it went wrong, or the last thing it said. */
function statusLine(status: BotStatus, sessionsLoaded: boolean, t: StepTranslator): string {
  if (status.state === "idle") {
    // 「还没有对话」 is a statement about the sessions; before they are in it is not known.
    if (status.lastPreview) {
      return previewLine(status.lastPreview);
    }
    return sessionsLoaded ? t("bot.nothingYet") : "";
  }
  if (status.state === "error") {
    // The state beside it already says 「出错了」; what the line adds is when. (It used to
    // fall through to the generic step word and read 「在处理 · 30 秒」 under 「出错了」.)
    return t("bot.errorAgo", {
      duration: formatDuration(Math.max(0, Date.now() - status.since), t),
    });
  }
  const step = stepLineText(status.stepText, t);
  const elapsed = formatDuration(Math.max(0, Date.now() - status.since), t);
  return `${step} · ${elapsed}`;
}

import { Bell, Bot as BotIcon, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { appRouter, useRoute } from "../../app/router.ts";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useLayout } from "../../app/useLayout.ts";
import { Sheet } from "../../components/Sheet.tsx";
import { deriveBotStatus, formatDuration, sortBots } from "../../domain/bot-status.ts";
import { plainMarks, spokenLines } from "../../domain/lead-line.ts";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import { stepLineText } from "../../domain/step-text.ts";
import { stripPreview } from "../../domain/timeline.ts";
import type { AttentionItem, Bot, BotState, BotStatus, SessionRow } from "../../domain/types.ts";
import { mainSessionKeyFor } from "../../domain/ui-user.ts";
import { useI18n } from "../../i18n/index.ts";
import { abortChat } from "../../rpc/chat.ts";
import { useStores } from "../../state/stores-context.tsx";
import { useCurrentUiUser } from "../../state/uiUserStore.ts";
import { ConversationList, NewRoomButton } from "../conversations/ConversationNav.tsx";
import { sortOpenAttention } from "../inbox/attention-actions.ts";
import { AttentionCard } from "../inbox/AttentionCard.tsx";
import { partitionOpen } from "../inbox/inbox-groups.ts";
import { SetupWizard } from "../system/wizard/SetupWizard.tsx";
import { fetchModelConfigured, SetupCard } from "./setup-card.tsx";

// The home page (spec 5.4): every bot as a card — state badge, step line, time, stop — with
// filter chips; the “needs you” and rooms strips reserve their place and stay hidden while the
// gateway has no data for them. Status comes from deriveBotStatus (§4.4), never from the page.

export type HomeFilter = "all" | "working" | "waiting" | "idle";

const FILTER_KEY = "kaijibot.control.home-filter.v1";

const FILTER_STATES: Record<Exclude<HomeFilter, "all">, BotState> = {
  working: "working",
  waiting: "waiting",
  idle: "idle",
};

function readStoredFilter(): HomeFilter {
  try {
    const raw = window.localStorage.getItem(FILTER_KEY);
    return raw === "working" || raw === "waiting" || raw === "idle" ? raw : "all";
  } catch {
    return "all";
  }
}

export type BotEntry = { bot: Bot; status: BotStatus };

/** One derived entry per bot, in display order (§4.4). */
export function deriveBotEntries(
  data: {
    bots: Bot[];
    rows: Record<string, SessionRow>;
    runs: Record<string, import("../../domain/types.ts").RunView>;
    attention: AttentionItem[];
  },
  now: number,
): BotEntry[] {
  return sortBots(
    data.bots.map((bot) => {
      const rows = Object.values(data.rows).filter(
        (entry) => botIdOfSessionKey(entry.key) === bot.id,
      );
      const runs = Object.values(data.runs).filter((run) => run.botId === bot.id);
      const open = data.attention.filter(
        (entry) =>
          entry.status === "open" &&
          (entry.agentId === bot.id ||
            (entry.sessionKey ? botIdOfSessionKey(entry.sessionKey) === bot.id : false)),
      );
      return { bot, status: deriveBotStatus({ bot, rows, runs, attention: open }, now) };
    }),
  );
}

function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

/* The row's preview can be a whole reply. The card shows two lines of it, so the DOM keeps a
   bounded head of the text — for the accessibility tree and for every re-render of the list. */
const PREVIEW_MAX_CHARS = 160;

export function previewLine(text: string): string {
  // A preview the gateway wrote may carry its own envelope — the Sender metadata block and a
  // timestamp before the words (recorded 2026-12-22: a bot's row read 「Sender (untrusted
  // metadata): ```json …」). The words alone are the preview, and no fence or blank line takes
  // one of its two lines (a card used to read 「```」 where the reply's first sentence was).
  // The words as said, not as marked (2026-12-22: 「**结论：9.9 更大。**」 on a bot's row).
  const plain = spokenLines(stripPreview(text)).map(plainMarks).join("\n");
  return plain.length > PREVIEW_MAX_CHARS ? `${plain.slice(0, PREVIEW_MAX_CHARS)}…` : plain;
}

export function HomePage() {
  const currentUser = useCurrentUiUser();
  const stores = useStores();
  const bots = stores.bots();
  const attention = stores.attention();
  const coordination = stores.coordination();
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const route = useRoute();
  const layout = useLayout();
  // The landing page of the 对话 tab on the phone and the narrow layout is the list itself
  // (spec §14.2) — no cards, no filters.
  const listLayout = layout === "phone" || layout === "narrow";
  const [filter, setFilter] = useState<HomeFilter>(readStoredFilter);
  const [pendingStop, setPendingStop] = useState<BotEntry | null>(null);
  const [stopError, setStopError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [lastDataAt, setLastDataAt] = useState(() => Date.now());
  const [slowConnect, setSlowConnect] = useState(false);
  // T5.8 first-run: null = not checked yet; false = no model configured → show the setup card.
  const [modelConfigured, setModelConfigured] = useState<boolean | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);

  // “Last update” for the disconnected header line: whenever the data behind the cards moves.
  useEffect(() => {
    setLastDataAt(Date.now());
  }, [bots.bots, bots.rows, bots.runs, attention.items]);

  // Loading skeletons show for at most 2 s, then the honest “still connecting” line.
  useEffect(() => {
    if (bots.agentsLoaded) {
      setSlowConnect(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowConnect(true), 2000);
    return () => window.clearTimeout(timer);
  }, [bots.agentsLoaded]);

  const now = Date.now();
  const entries = deriveBotEntries(
    { bots: bots.bots, rows: bots.rows, runs: bots.runs, attention: attention.items },
    now,
  );

  const visible =
    filter === "all"
      ? entries
      : entries.filter((entry) => entry.status.state === FILTER_STATES[filter]);

  const connected = connection.status === "connected";
  const disconnected =
    connection.status === "reconnecting" ||
    connection.status === "idle" ||
    connection.status === "connecting";

  // First-run check (T5.8): while connected, ask the config snapshot whether any model is
  // configured; a fresh install (nothing set) shows the setup card. Re-checked after the
  // wizard overlay closes so the card disappears the moment a model exists.
  useEffect(() => {
    if (!connected) {
      setModelConfigured(null);
      return;
    }
    let alive = true;
    fetchModelConfigured(connection.request)
      .then((configured) => {
        if (alive) {
          setModelConfigured(configured);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [connected, connection.request, wizardOpen]);

  const applyFilter = (next: HomeFilter) => {
    setFilter(next);
    try {
      window.localStorage.setItem(FILTER_KEY, next);
    } catch {
      // Storage can be unavailable (private mode); the chip still works for this visit.
    }
  };

  const confirmStop = async () => {
    const entry = pendingStop;
    if (!entry) {
      return;
    }
    setStopping(true);
    setStopError(null);
    try {
      await abortChat(connection.request, {
        sessionKey: entry.status.sessionKey ?? mainSessionKeyFor(entry.bot.id, currentUser),
        runId: entry.status.runId,
      });
      setPendingStop(null);
    } catch (error) {
      setStopError(String(error).slice(0, 200));
    } finally {
      setStopping(false);
    }
  };

  return (
    <section className="page page-home" data-route="home">
      <header className="page-home__header">
        {listLayout ? (
          // The landing page of the 对话 tab on the phone and the narrow layout is the list
          // itself (spec §14.2); its header carries the new-room button instead of the filters.
          <NewRoomButton />
        ) : (
          <div className="filter-chips" role="group" aria-label={t("home.filterLabel")}>
            {(
              [
                ["all", "home.filterAll"],
                ["working", "home.filterWorking"],
                ["waiting", "home.filterWaiting"],
                ["idle", "home.filterIdle"],
              ] as const
            ).map(([key, labelKey]) => (
              <button
                key={key}
                type="button"
                className={`filter-chip${filter === key ? " is-active" : ""}`}
                aria-pressed={filter === key}
                onClick={() => applyFilter(key)}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>
        )}
        {disconnected ? (
          <p className="page-home__last-update" data-testid="last-update">
            {t("home.lastUpdate", { time: clockTime(lastDataAt) })}
          </p>
        ) : null}
      </header>
      {!bots.agentsLoaded ? (
        slowConnect ? (
          <p className="page-home__connecting">{t("home.stillConnecting")}</p>
        ) : (
          <div aria-hidden className="bot-card-skeletons">
            {[0, 1].map((row) => (
              <div
                key={row}
                className="bot-card-skeleton"
                style={{ animationDelay: `${row * 120}ms` }}
              />
            ))}
          </div>
        )
      ) : entries.length === 0 ? (
        <div className="page-home__empty">
          <span className="page-home__empty-icon" aria-hidden>
            <BotIcon size={26} />
          </span>
          <p>{t("home.empty")}</p>
          <p className="page-home__empty-hint">{t("home.emptyHint")}</p>
        </div>
      ) : listLayout ? (
        // The list itself (spec §14.2): the same rows the selector column shows, full width.
        // The setup card keeps its place above it — a first run must still be finished.
        <>
          {modelConfigured === false && connected ? (
            <SetupCard
              onLaunch={() => {
                setWizardOpen(true);
              }}
            />
          ) : null}
          <ConversationList route={route} />
        </>
      ) : (
        <>
          {modelConfigured === false && connected ? (
            <SetupCard
              onLaunch={() => {
                setWizardOpen(true);
              }}
            />
          ) : null}
          <NeedsYouStrip items={attention.items} />
          <RoomsStrip rooms={coordination.rooms} />
          <div className="bot-card-list" data-testid="bot-cards">
            {visible.map((entry) => (
              <BotCard
                key={entry.bot.id}
                entry={entry}
                connected={connected}
                sessionsLoaded={bots.sessionsLoaded}
                onStop={() => setPendingStop(entry)}
              />
            ))}
            {visible.length === 0 ? (
              <p className="page-home__none">{t("home.filterNone")}</p>
            ) : null}
          </div>
        </>
      )}
      <Sheet
        open={pendingStop !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingStop(null);
            setStopError(null);
          }
        }}
        title={pendingStop ? t("home.stopConfirmTitle", { name: pendingStop.bot.name }) : ""}
      >
        {pendingStop ? (
          <div className="stop-sheet">
            <p className="stop-sheet__step">{stepLineText(pendingStop.status.stepText, t)}</p>
            {stopError ? (
              <p className="stop-sheet__error" role="alert">
                {t("home.stopFailed", { error: stopError })}
              </p>
            ) : null}
            <div className="stop-sheet__actions">
              <button type="button" className="btn" onClick={() => setPendingStop(null)}>
                {t("action.cancel")}
              </button>
              <button
                type="button"
                className="btn btn-push"
                data-variant="danger"
                disabled={stopping}
                data-testid="confirm-stop"
                onClick={() => void confirmStop()}
              >
                {t("action.stop")}
              </button>
            </div>
          </div>
        ) : null}
      </Sheet>
      <SetupWizard
        open={wizardOpen}
        onClose={() => {
          setWizardOpen(false);
        }}
      />
    </section>
  );
}

function BotCard({
  entry,
  connected,
  sessionsLoaded,
  onStop,
}: {
  entry: BotEntry;
  connected: boolean;
  /** Whether the sessions are in: until they are, an idle badge says nothing about a conversation. */
  sessionsLoaded: boolean;
  onStop: () => void;
}) {
  const { t } = useI18n();
  const { bot, status } = entry;
  const working = status.state === "working";
  // 「还没有对话」 is a statement about the sessions; before they are in it is not known (seen
  // live 2026-12-22: every card said it for the seconds a booting gateway took to answer).
  const waiting = status.state === "idle" && !status.lastPreview && !sessionsLoaded;
  const time =
    working || status.state === "waiting"
      ? t("home.activeFor", { duration: formatDuration(Math.max(0, Date.now() - status.since), t) })
      : status.lastAt
        ? t("bot.lastActive", {
            duration: formatDuration(Math.max(0, Date.now() - status.lastAt), t),
          })
        : "";
  return (
    <div className={`bot-card bot-card--${status.state}`} data-bot-id={bot.id}>
      {/* The href is the fallback; the click intercepts it — a bare anchor would RELOAD the
          whole SPA (new socket, initial sync, lost in-memory state) on every card tap. */}
      <a
        className="bot-card__main"
        href={`${appRouter.location.dir}bot?id=${encodeURIComponent(bot.id)}`}
        onClick={(event) => {
          event.preventDefault();
          appRouter.navigate("bot", { id: bot.id });
        }}
      >
        <span aria-hidden className="bot-card__avatar">
          {bot.emoji ?? bot.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="bot-card__body">
          <span className="bot-card__name">
            <span className="bot-card__name-text">{bot.name}</span>
            {bot.isDefault ? (
              <span className="bot-card__default">{t("home.defaultMark")}</span>
            ) : null}
            <span
              className={`bot-card__badge${connected ? "" : " is-grey"}`}
              data-state={status.state}
            >
              {t(`bot.state.${status.state}`)}
            </span>
          </span>
          <span
            className={`bot-card__step${waiting ? " is-waiting" : ""}`}
            data-testid="step-line"
            data-waiting={waiting ? "true" : undefined}
          >
            {status.state === "idle"
              ? // An idle bot with nothing said yet used to fall through to the generic step
                // word and read 「在处理」 while doing nothing.
                status.lastPreview
                ? previewLine(status.lastPreview)
                : sessionsLoaded
                  ? t("bot.nothingYet")
                  : ""
              : stepLineText(status.stepText, t)}
          </span>
        </span>
        <span className="bot-card__time">{time}</span>
      </a>
      {working ? (
        <button
          type="button"
          className="bot-card__stop"
          data-testid="stop-button"
          onClick={(event) => {
            event.preventDefault();
            onStop();
          }}
        >
          {t("action.stop")}
        </button>
      ) : null}
    </div>
  );
}

/** The “needs you” strip (spec 5.4): the count line plus the first open card, inline-actionable
 *  like the inbox (§5.5). N1 (.goal/SPEC-needs-you-activity.md §3): the count is the decisions
 *  waiting; with only failed runs and nothing to decide the line says how many failed and
 *  carries the first one; a completion notice alone is no reason for the strip. */
export function NeedsYouStrip({ items }: { items: AttentionItem[] }) {
  const { t } = useI18n();
  const open = sortOpenAttention(items.filter((entry) => entry.status === "open"));
  const { decisions, errors } = partitionOpen(open);
  const strip = (line: string, card: AttentionItem | undefined) => (
    <div className="home-strip home-strip--needs-you">
      <a
        className="home-strip__line"
        href={`${appRouter.location.dir}inbox`}
        onClick={(event) => {
          // Intercepted so the SPA navigates instead of reloading (same as the bot cards).
          event.preventDefault();
          appRouter.navigate("inbox");
        }}
      >
        <span className="home-strip__icon" aria-hidden>
          <Bell size={16} />
        </span>
        <span data-testid="home-needs-you-count">{line}</span>
        <span className="home-strip__action">
          {t("home.view")}
          <ChevronRight size={14} aria-hidden />
        </span>
      </a>
      {card ? <AttentionCard item={card} /> : null}
    </div>
  );
  if (decisions.length > 0) {
    return strip(t("home.needsYouStrip", { count: String(decisions.length) }), decisions[0]);
  }
  if (errors.length > 0) {
    return strip(t("home.errorsStrip", { count: String(errors.length) }), errors[0]);
  }
  return null;
}

/** The rooms strip (spec 5.4): hidden until a room exists (the rooms page comes in T4). */
export function RoomsStrip({ rooms }: { rooms: Array<{ id: string; name: string }> }) {
  const { t } = useI18n();
  if (rooms.length === 0) {
    return null;
  }
  return (
    <div className="home-strip home-strip--rooms">
      <span className="home-strip__title">{t("home.rooms")}</span>
      <div className="home-strip__rooms">
        {rooms.slice(0, 6).map((room) => (
          <a
            key={room.id}
            className="room-chip"
            href={`${appRouter.location.dir}room?id=${encodeURIComponent(room.id)}`}
            onClick={(event) => {
              // Intercepted so the SPA navigates instead of reloading (same as the bot cards).
              event.preventDefault();
              appRouter.navigate("room", { id: room.id });
            }}
          >
            {room.name}
          </a>
        ))}
      </div>
    </div>
  );
}

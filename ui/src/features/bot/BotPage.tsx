import { Info } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useRoute, appRouter } from "../../app/router.ts";
import { useShell } from "../../app/shell-context.tsx";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { deriveBotStatus, sessionBusy } from "../../domain/bot-status.ts";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import { blocksOf, retryTextOf } from "../../domain/work-block.ts";
import { useI18n } from "../../i18n/index.ts";
import { abortChat, fetchChatHistory, sendChat } from "../../rpc/chat.ts";
import { sendHandoff } from "../../rpc/coordination.ts";
import { subscribeSessionMessages, unsubscribeSessionMessages } from "../../rpc/sessions.ts";
import {
  applyChatHistory,
  applySendFailed,
  applySending,
  applySent,
  openChatSession,
  timelineOf,
} from "../../state/chatStore.ts";
import { useStores } from "../../state/stores-context.tsx";
import { QuestionCard } from "../inbox/question-card.tsx";
import { setGatewayAudioClient } from "./composer/audio-playback.ts";
import { Composer, type SubmitInfo, type SubmitPhase } from "./composer/Composer.tsx";
import { SenderHandoffCard } from "./handoff-cards.tsx";
import { InfoPanel } from "./info-panel/InfoPanel.tsx";
import { CurrentStepBar } from "./run/CurrentStepBar.tsx";
import { Timeline } from "./timeline/Timeline.tsx";

// The bot page (spec 5.6): one bot, one continuous conversation. T2.3 lands the header and the
// timeline (history pull + live stream); the composer, info panel and run visuals come in the
// following cards. The chat store is the page's own instance — one session at a time.

const HISTORY_LIMIT = 50;
const HISTORY_MAX_CHARS = 20_000;

export function BotPage() {
  const { params } = useRoute();
  const { t } = useI18n();
  const stores = useStores();
  const bots = stores.bots();
  const connection = useGatewayConnection();
  const [infoOpen, setInfoOpen] = useState(false);
  /** The history pull this page last made for a conversation and could not finish (spec §14.4). */
  const [historyTry, setHistoryTry] = useState<{
    key: string;
    failed: boolean;
    attempt: number;
  } | null>(null);
  /** How many tail messages this conversation's pull asks for; 「加载更早」 grows it. */
  const [historyLimit, setHistoryLimit] = useState(HISTORY_LIMIT);
  // On the wide layout the shell's details column carries the info panel (spec §14.1).
  const { railManaged } = useShell();
  const botId = params.id ?? "";
  const bot = bots.bots.find((entry) => entry.id === botId);
  const chatStore = stores.chat;
  // The page IS the bot's own conversation (`agent:<id>:main`) unless the address names another
  // one. It must never fall to "the first session row that carries this bot's id": room
  // sessions (`agent:main:dashboard:…`) and subagent children (`agent:main:subagent:…`) carry
  // it too, so the page used to open — and send into — whichever was last active.
  const sessionKey = useMemo(
    () => (params.session ? params.session : sessionMainKey(botId)),
    [botId, params.session],
  );

  // The page owns one chat store; on session change it shows what the conversation last had
  // (kept from the last visit) and pulls the history over it, then subscribes. The pull waits
  // for the hello: requests before it are rejected with "gateway not connected" (connection
  // guard), and the connected flip re-runs this effect (live: T2.5 empty-timeline).
  const connected = connection.status === "connected";
  // A pull the gateway refused is not an empty conversation: the page says so and offers to try
  // again (spec §14.4). `attempt` is THIS conversation's retry count; another starts from zero.
  const attempt = historyTry?.key === sessionKey ? historyTry.attempt : 0;
  const historyFailed = historyTry?.key === sessionKey ? historyTry.failed : false;
  useEffect(() => {
    chatStore.setState((state) => openChatSession(state, sessionKey));
    if (!connected) {
      return;
    }
    let cancelled = false;
    const pull = async () => {
      try {
        const rows = await fetchChatHistory(connection.request, {
          sessionKey,
          limit: historyLimit,
          maxChars: HISTORY_MAX_CHARS,
        });
        if (!cancelled) {
          chatStore.setState((state) => applyChatHistory(state, sessionKey, rows, historyLimit));
          setHistoryTry(null);
        }
      } catch {
        if (!cancelled) {
          chatStore.setState((state) => ({ ...state, loading: false }));
          setHistoryTry({ key: sessionKey, failed: true, attempt });
        }
      }
    };
    void pull();
    void subscribeSessionMessages(connection.request, { sessionKeys: [sessionKey] }).catch(
      () => {},
    );
    return () => {
      cancelled = true;
      // The gateway keeps per-connection subscriptions until told otherwise; without this,
      // every visited bot page stays subscribed for the whole connection (review finding).
      void unsubscribeSessionMessages(connection.request, { sessionKeys: [sessionKey] }).catch(
        () => {},
      );
    };
  }, [sessionKey, stores, chatStore, connected, attempt, historyLimit]);
  const retryHistory = () =>
    setHistoryTry((prev) => ({
      key: sessionKey,
      failed: false,
      attempt: (prev?.key === sessionKey ? prev.attempt : 0) + 1,
    }));

  // Attention items are selected at the top level (a hook) and consumed by the selectors below.
  const attentionItems = stores.attention((state) => state.items);
  const run = useMemo(() => {
    const rows = Object.values(bots.rows).filter((entry) => botIdOfSessionKey(entry.key) === botId);
    const runs = Object.values(bots.runs).filter((entry) => entry.botId === botId);
    const attention = attentionItems.filter((item) => item.agentId === botId);
    return deriveBotStatus(
      { bot: bot ?? { id: botId, name: botId }, rows, runs, attention },
      Date.now(),
    );
  }, [bots.rows, bots.runs, botId, bot, attentionItems]);

  // The bot's own open question (§8.8): the same card as the inbox, answered in place.
  const openQuestion = stores.attention((state) =>
    state.items.find(
      (item) => item.kind === "question" && item.status === "open" && item.agentId === botId,
    ),
  );

  // Read-aloud speaks via gateway tts.convert; the module holds the client like the old UI's
  // app bootstrap does (ui/src/ui/app-gateway.ts:294).
  useEffect(() => {
    setGatewayAudioClient(connection);
  }, [connection]);

  // Subscribing to the chat store: new frames re-render the timeline — history rows and the
  // runs seen live, with each turn's work read off its rows (spec §14.5).
  const chatState = chatStore();
  const entries = useMemo(
    () =>
      timelineOf(chatState, runsFor(chatState.sessionKey, bots.runs), {
        // The session row says a run is in flight: the turn the page never saw start is running
        // — unless the row is one the gateway left behind after a stop (domain/bot-status.ts).
        sessionRunning:
          chatState.sessionKey !== null &&
          sessionBusy(bots.rows[chatState.sessionKey], runsFor(chatState.sessionKey, bots.runs)),
      }),
    [chatState, bots.runs, bots.rows],
  );

  // After a reload the runs this page watched are gone; when the transcript's last row says the
  // turn was stopped and the session row still says `running`, the ending is put back as a run,
  // so the row is not believed (the bot is not 「在干活」, no typing dots, the block says 已停止).
  // The history and the session snapshot arrive in either order: both are inputs.
  const chatSessionKey = chatState.sessionKey;
  const chatLoading = chatState.loading;
  const chatRows = chatState.rows;
  const botRows = bots.rows;
  const botRuns = bots.runs;
  useEffect(() => {
    const key = chatSessionKey;
    if (!key || chatLoading || chatRows.length === 0) {
      return;
    }
    const row = botRows[key];
    if (!row || row.status !== "running") {
      return;
    }
    if (runsFor(key, botRuns).some((entry) => entry.state === "running")) {
      return;
    }
    const tail = chatRows.at(-1);
    if (tail?.role !== "assistant" || tail.stopReason !== "aborted") {
      return;
    }
    stores.bots.getState().settleSession(key, (tail.timestamp ?? 0) + (tail.durationMs ?? 0));
  }, [chatSessionKey, chatLoading, chatRows, botRows, botRuns, stores]);

  // The current-step bar (§5.11): the newest still-running run of this session, or the waiting
  // wording. A run the page joined mid-flight has no tracked run view — the gateway's running
  // row still says working, so the bar (and its stop) must show for that case too.
  const activeRun = useMemo(() => {
    const candidates = runsFor(chatState.sessionKey, bots.runs)
      .filter((entry) => entry.state === "running")
      .toSorted((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
    return candidates.at(-1) ?? null;
  }, [chatState.sessionKey, bots.runs]);
  const midJoinWorking = run.state === "working" && run.sessionKey === chatState.sessionKey;
  // A block that is running says so itself, with its own line and its own stop. The step bar
  // is for what has no block to speak for it: a run the page joined mid-flight, before any
  // row of it has landed — and, always, a run that waits for the user.
  const hasRunningBlock = useMemo(
    () => blocksOf(entries).some((entry) => (entry.block?.state ?? entry.run.state) === "running"),
    [entries],
  );
  const barMode: "working" | "waiting" | null =
    run.state === "waiting"
      ? "waiting"
      : (activeRun || midJoinWorking) && !hasRunningBlock
        ? "working"
        : null;

  // A message is on the timeline at once (spec §14.5): the chat store holds it until the
  // gateway's own row and the run it started take over.
  const onSubmit = (phase: SubmitPhase, info: SubmitInfo) => {
    chatStore.setState((state) => {
      if (phase === "sending") {
        return applySending(state, {
          localId: info.sendId,
          text: info.text,
          at: Date.now(),
          runId: null,
          echoed: false,
          steer: info.steer,
        });
      }
      if (phase === "sent") {
        return applySent(state, info.sendId, info.runId);
      }
      return applySendFailed(state, info.sendId);
    });
  };

  // 重试 re-sends the last user message verbatim (§5.11 step 6) — unless the bot said
  // something after it; what a failed turn leaves behind does not count (domain/work-block.ts).
  const retryText = useMemo(() => retryTextOf(chatState.rows), [chatState.rows]);
  const retry = retryText ? { text: retryText } : null;

  const onStop = () => {
    const key = chatState.sessionKey;
    if (!key) {
      return;
    }
    // A runId narrows the abort to that run; without one (mid-join, or a waiting item whose
    // run the page never saw) the gateway aborts every run of the session.
    void abortChat(connection.request, {
      sessionKey: key,
      ...(activeRun?.runId ? { runId: activeRun.runId } : {}),
    }).catch(() => {});
  };

  // §7.4 handoff wiring: the OTHER bots are the @ targets; the sender card strip shows this
  // bot's recent handoff records; 交给总管 falls back to the default bot.
  const otherBots = bots.bots
    .filter((entry) => entry.id !== botId)
    .map((entry) => ({ id: entry.id, name: entry.name || entry.id }));
  const coordination = stores.coordination((state) => state);
  const defaultBotId = bots.bots.find((entry) => entry.isDefault)?.id ?? null;
  const coordinatorId = coordination.coordinatorAgentId ?? defaultBotId;
  const botNameOf = (id: string) => bots.bots.find((entry) => entry.id === id)?.name || id;
  const recentHandoffs = coordination.handoffs
    .filter((entry) => entry.fromAgentId === botId)
    .slice(0, 3);
  const openHandoff = (record: import("../../domain/types.ts").HandoffRecord) => {
    // A failed handoff delivered nothing to open; every other record's brief sits in the
    // receiver's main conversation.
    if (record.status !== "failed" && record.toAgentId !== botId) {
      appRouter.navigate("bot", { id: record.toAgentId });
    }
  };
  const handoff = (toAgentId: string, message: string, quote?: string) => {
    setErrorOverlay(null);
    void sendHandoff(connection.request, {
      toAgentId,
      message,
      fromAgentId: botId,
      ...(quote !== undefined ? { quote } : {}),
    }).catch((cause: unknown) => {
      setErrorOverlay(String(cause).slice(0, 200));
    });
  };
  // 交给总管 (§7.6): a handoff to the coordinator that additionally asks it to dispatch —
  // the request carries `coordinator: true`, which prepends 「请由你来分派这件事。」.
  const coordinatorHandoff = (message: string, quote?: string) => {
    if (!coordinatorId) {
      return;
    }
    setErrorOverlay(null);
    void sendHandoff(connection.request, {
      toAgentId: coordinatorId,
      message,
      fromAgentId: botId,
      coordinator: true,
      ...(quote !== undefined ? { quote } : {}),
    }).catch((cause: unknown) => {
      setErrorOverlay(String(cause).slice(0, 200));
    });
  };
  const [errorOverlay, setErrorOverlay] = useState<string | null>(null);

  const onRetry = (message: string) => {
    void sendChat(connection.request, {
      sessionKey,
      message,
      idempotencyKey: `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    }).catch(() => {});
  };

  return (
    <section className="page page-bot" data-route="bot">
      {/* The reading column (header, timeline, composer); the info panel is its second column. */}
      <div className="page-bot__column">
        <header className="page-bot__header">
          <span className="page-bot__name">{bot?.name ?? botId}</span>
          <span className="page-bot__status" data-state={run.state}>
            {t(`bot.state.${run.state}`)}
          </span>
          {/* On the wide layout the shell's details column carries the info panel. */}
          {!railManaged ? (
            <button
              type="button"
              className="page-bot__info-toggle touch-hit"
              aria-label={t("info.toggle")}
              data-testid="info-toggle"
              onClick={() => setInfoOpen((value) => !value)}
            >
              <Info aria-hidden="true" />
            </button>
          ) : null}
        </header>
        {barMode ? (
          <CurrentStepBar
            run={activeRun ?? { runId: "", sessionKey, state: "running", steps: [], children: [] }}
            mode={barMode}
            waitingKind={openQuestion ? "question" : undefined}
            onStop={onStop}
          />
        ) : null}
        {openQuestion ? (
          <div className="page-bot__question">
            <QuestionCard item={openQuestion} />
          </div>
        ) : null}
        {recentHandoffs.length > 0 ? (
          <div className="page-bot__handoffs" data-testid="handoff-strip">
            {recentHandoffs.map((entry) => (
              <SenderHandoffCard
                key={entry.id}
                record={entry}
                toName={botNameOf(entry.toAgentId)}
                onOpen={openHandoff}
              />
            ))}
          </div>
        ) : null}
        {errorOverlay ? (
          <p className="composer__error" role="alert">
            {errorOverlay}
          </p>
        ) : null}
        {params.session && params.session !== sessionMainKey(botId) ? (
          <div className="page-bot__banner">{t("bot.otherThreadBanner")}</div>
        ) : null}
        <div className="page-bot__timeline">
          <Timeline
            entries={entries}
            sessionKey={sessionKey}
            hasMore={chatState.hasMore}
            loading={chatState.loading}
            emptyText={t("bot.empty", { name: bot?.name ?? botId })}
            topicDivided={chatState.topicDivided}
            pending={midJoinWorking && !hasRunningBlock}
            handoffTargets={otherBots}
            coordinatorId={coordinatorId}
            onHandoff={handoff}
            onCoordinatorHandoff={coordinatorHandoff}
            onLoadEarlier={() => setHistoryLimit((value) => value + 100)}
            onStop={onStop}
            retry={retry}
            onRetry={onRetry}
            failed={historyFailed && !chatState.loading}
            onRetryHistory={retryHistory}
          />
        </div>
        <Composer
          sessionKey={sessionKey}
          botName={bot?.name ?? botId}
          running={run.state === "working" || run.state === "waiting"}
          model={bot?.model?.primary}
          thinkingLevel="auto"
          handoffTargets={otherBots}
          onSend={() => {}}
          onSubmit={onSubmit}
          onHandoff={(toAgentId, message) => handoff(toAgentId, message)}
          onNewTopic={() =>
            chatStore.setState((state) => ({ ...state, topicDivided: true, rows: [] }))
          }
        />
      </div>
      {railManaged ? null : (
        <aside className={`page-bot__info${infoOpen ? " is-open" : ""}`} data-testid="info-aside">
          <InfoPanel
            botId={botId}
            sessionKey={sessionKey}
            bot={bot ? { id: bot.id, name: bot.name, model: bot.model?.primary } : undefined}
            runs={runsFor(chatState.sessionKey, bots.runs)}
          />
        </aside>
      )}
    </section>
  );
}

function sessionMainKey(botId: string): string {
  return `agent:${botId}:main`;
}

function runsFor(
  sessionKey: string | null,
  runs: Record<string, import("../../domain/types.ts").RunView>,
) {
  if (!sessionKey) {
    return [];
  }
  return Object.values(runs).filter((entry) => entry.sessionKey === sessionKey);
}

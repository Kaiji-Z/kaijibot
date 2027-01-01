import { Info } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useDisplayPrefs } from "../../app/display-prefs.ts";
import { appRouter, navigate, useRoute } from "../../app/router.ts";
import { useShell } from "../../app/shell-context.tsx";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { deriveBotStatus, deriveSessionStatus, sessionBusy } from "../../domain/bot-status.ts";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import { sessionMainKey, sessionTitleOf } from "../../domain/session-list.ts";
import type { SessionRow } from "../../domain/types.ts";
import { blocksOf, editTextOf, regenerateTextOf, retryTextOf } from "../../domain/work-block.ts";
import { useI18n } from "../../i18n/index.ts";
import { abortChat, fetchChatHistory, fetchChatSnapshot, sendChat } from "../../rpc/chat.ts";
import { subscribeSessionMessages, unsubscribeSessionMessages } from "../../rpc/sessions.ts";
import {
  applyChatHistory,
  applySendFailed,
  applySending,
  applySent,
  openChatSession,
  timelineOf,
} from "../../state/chatStore.ts";
import { newTopicStarted } from "../../state/new-topic.ts";
import { useStores } from "../../state/stores-context.tsx";
import { useCurrentUiUser } from "../../state/uiUserStore.ts";
import { QuestionCard } from "../inbox/question-card.tsx";
import { setGatewayAudioClient } from "./composer/audio-playback.ts";
import { Composer, type SubmitInfo, type SubmitPhase } from "./composer/Composer.tsx";
import { useVendorConversation } from "./composer/use-vendor-conversation.ts";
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
  const currentUser = useCurrentUiUser();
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
    () => (params.session ? params.session : sessionMainKey(botId, currentUser)),
    [botId, params.session, currentUser],
  );

  // The page owns one chat store; on session change it shows what the conversation last had
  // (kept from the last visit) and pulls the history over it, then subscribes. The pull waits
  // for the hello: requests before it are rejected with "gateway not connected" (connection
  // guard), and the connected flip re-runs this effect (live: T2.5 empty-timeline).
  const connected = connection.status === "connected";
  // The info rail changed the open conversation on the gateway (its 「清空上下文」): the page
  // pulls the history again, from whichever column the rail is in.
  const reloadAsk = chatStore((state) => state.reloadAsk);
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
          // The record stays with the attempt it had: nulling it dropped the derived `attempt`
          // back to 0, and this effect ran again — a second pull and a resubscribe right after
          // the first (review 2026-12-23).
          setHistoryTry({ key: sessionKey, failed: false, attempt });
        }
      } catch {
        if (!cancelled) {
          chatStore.setState((state) => ({ ...state, loading: false }));
          setHistoryTry({ key: sessionKey, failed: true, attempt });
        }
      }
    };
    void pull();
    void subscribeSessionMessages(connection.request, { sessionKeys: [sessionKey] })
      .then(({ keys }) => {
        // The gateway files a session under its lower-case key and keys every event to it. An
        // address with capitals in its key names the same conversation but shows none of its
        // replies (lab 2026-12-28), so the page moves to the key the gateway answered with; the
        // effect runs again for it, and the cleanup lets the typed key go. The address is
        // replaced, not pushed: back returns to where this page was opened from.
        const filed = keys[0];
        if (!cancelled && filed && filed !== sessionKey) {
          navigate("bot", { ...appRouter.location.params, session: filed }, { replace: true });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      // The gateway keeps per-connection subscriptions until told otherwise; without this,
      // every visited bot page stays subscribed for the whole connection (review finding).
      void unsubscribeSessionMessages(connection.request, { sessionKeys: [sessionKey] }).catch(
        () => {},
      );
    };
  }, [sessionKey, stores, chatStore, connected, attempt, historyLimit, reloadAsk]);
  const retryHistory = () =>
    setHistoryTry((prev) => ({
      key: sessionKey,
      failed: false,
      attempt: (prev?.key === sessionKey ? prev.attempt : 0) + 1,
    }));

  // What the composer's chips say (operator 2026-12-22: they must read the session, not a
  // constant): the session row as the gateway holds it. A row always carries the model in force
  // as a provider beside an id (live 2026-12-22), so a reload shows what was picked before, and
  // every pick arrives through `sessions.changed`. A row with no model yet means the bot's.
  const botModel = bot?.model?.primary;
  // A conversation on a vendor's own agent says so (C2): the vendor, and the model once its
  // session runs — `agents.list` names a configured provider's first model as such a bot's
  // nominal default, which is not what the conversation runs on. A switch names the vendor's
  // model on the row itself, and that stands.
  const vendor = useVendorConversation(sessionKey, bots.rows[sessionKey]?.updatedAt);
  const rowModel = modelRefOfRow(bots.rows[sessionKey]);
  const onVendor = vendor !== null && !(rowModel ?? "").startsWith(`${vendor.backend}/`);
  const sessionModel = onVendor
    ? `${vendor.backend}${vendor.current ? `/${vendor.current}` : ""}`
    : (rowModel ?? botModel);
  // A session other than the bot's own is named in the header — the name the user gave, else
  // what the gateway titled it (the rail's 会话 tab lists and renames them).
  const sessionTitle =
    sessionKey === sessionMainKey(botId, currentUser)
      ? null
      : sessionTitleOf(bots.rows[sessionKey] ?? {}, t("info.untitledSession"));

  // Attention items are selected at the top level (a hook) and consumed by the selectors below.
  const attentionItems = stores.attention((state) => state.items);
  const activity = useMemo(
    () => ({
      bot: bot ?? { id: botId, name: botId },
      rows: Object.values(bots.rows).filter((entry) => botIdOfSessionKey(entry.key) === botId),
      runs: Object.values(bots.runs).filter((entry) => entry.botId === botId),
      attention: attentionItems.filter((item) => item.agentId === botId),
    }),
    [bots.rows, bots.runs, botId, bot, attentionItems],
  );
  // The header chip says how the BOT is doing — every conversation of it.
  const run = useMemo(() => deriveBotStatus(activity, Date.now()), [activity]);
  // The open conversation's own state. The composer's mode, the stop bar and the question card
  // read the bot-wide state until 2026-12-23: with the bot's own conversation busy, a side
  // conversation's composer went into steer mode — every message left as `sessions.steer` into
  // an idle session, and the bar offered a stop for a turn that was not this one's.
  const sessionRun = useMemo(
    () => deriveSessionStatus(activity, sessionKey, Date.now()),
    [activity, sessionKey],
  );

  // The conversation's own open question (§8.8): the same card as the inbox, answered in place.
  // A question another conversation of this bot asked is that one's to answer.
  const openQuestion = stores.attention((state) =>
    state.items.find(
      (item) =>
        item.kind === "question" &&
        item.status === "open" &&
        item.agentId === botId &&
        (!item.sessionKey || item.sessionKey === sessionKey),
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
  const displayPrefs = useDisplayPrefs();
  const entries = useMemo(
    () =>
      timelineOf(chatState, runsFor(chatState.sessionKey, bots.runs), {
        // The session row says a run is in flight: the turn the page never saw start is running
        // — unless the row is one the gateway left behind after a stop (domain/bot-status.ts).
        sessionRunning:
          chatState.sessionKey !== null &&
          sessionBusy(bots.rows[chatState.sessionKey], runsFor(chatState.sessionKey, bots.runs)),
        // The reply-metadata line (ⓘ) and the context window it shows the reply against
        // (the session row's contextTokens — the same figure /status reads).
        replyMeta: displayPrefs.replyMeta,
        contextTokens: chatState.sessionKey
          ? bots.rows[chatState.sessionKey]?.contextTokens
          : undefined,
      }),
    [chatState, bots.runs, bots.rows, displayPrefs.replyMeta],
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
  const midJoinWorking = sessionRun.state === "working";
  // A block that is running says so itself, with its own line and its own stop. The step bar
  // is for what has no block to speak for it: a run the page joined mid-flight, before any
  // row of it has landed — and, always, a run that waits for the user.
  const hasRunningBlock = useMemo(
    () => blocksOf(entries).some((entry) => (entry.block?.state ?? entry.run.state) === "running"),
    [entries],
  );
  const barMode: "working" | "waiting" | null =
    sessionRun.state === "waiting"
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

  // 重新生成 (chat-parity C1): the last reply of an idle conversation offers to ask its turn
  // again — the same road as 重试. While a run is on, nothing is offered: the next words are
  // already coming.
  const regenerateText = useMemo(() => regenerateTextOf(chatState.rows), [chatState.rows]);
  const conversationBusy = sessionRun.state === "working" || sessionRun.state === "waiting";
  const regenerate =
    !conversationBusy && !activeRun && regenerateText ? { text: regenerateText } : null;

  // 编辑 (chat-parity C2): the last message the user sent offers to go back into the box,
  // answered or not. The box takes the words and the keyboard; what leaves it is a new turn,
  // and the old message stays where it is. While a run is on, nothing is offered.
  const editText = useMemo(() => editTextOf(chatState.rows), [chatState.rows]);
  const edit = !conversationBusy && !activeRun && editText ? { text: editText } : null;
  const onEdit = (text: string) => {
    const key = chatState.sessionKey;
    if (!key) {
      return;
    }
    const drafts = stores.drafts.getState();
    drafts.patch(key, { text });
    drafts.askFocus(key);
  };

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
          {sessionTitle ? (
            <span className="page-bot__session" data-testid="page-session-title">
              {sessionTitle}
            </span>
          ) : null}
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
        <div className="page-bot__timeline">
          <Timeline
            entries={entries}
            sessionKey={sessionKey}
            hasMore={chatState.hasMore}
            loading={chatState.loading}
            emptyText={t("bot.empty", { name: bot?.name ?? botId })}
            topicDivided={chatState.topicDivided}
            pending={midJoinWorking && !hasRunningBlock}
            onLoadEarlier={() => setHistoryLimit((value) => value + 100)}
            onStop={onStop}
            retry={retry}
            onRetry={onRetry}
            regenerate={regenerate}
            edit={edit}
            onEdit={onEdit}
            failed={historyFailed && !chatState.loading}
            onRetryHistory={retryHistory}
            // A frame of the reply's stream was dropped: the gateway hands over the words so
            // far (a gateway without the method answers with an error: the final carries all).
            onStreamGap={(runId) =>
              fetchChatSnapshot(connection.request, { sessionKey, runId })
                .then((snapshot) => (snapshot.runId ? snapshot.text : null))
                .catch(() => null)
            }
          />
        </div>
        <Composer
          sessionKey={sessionKey}
          botName={bot?.name ?? botId}
          running={sessionRun.state === "working" || sessionRun.state === "waiting"}
          model={sessionModel}
          defaultModel={vendor?.conversation === "configured" ? undefined : botModel}
          vendor={vendor}
          thinkingLevel={bots.rows[sessionKey]?.thinkingLevel}
          onSend={() => {}}
          onSubmit={onSubmit}
          onNewTopic={() => newTopicStarted(stores, sessionKey)}
          // The context is clear on the gateway's side: pull again so the page shows what it
          // holds now instead of the rows from before.
          onReset={() => {
            chatStore.setState((state) => ({ ...state, rows: [] }));
            retryHistory();
          }}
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

/** The session's own model as one `provider/model` reference — the gateway stores the
 *  reference whole, but an older row may carry the id and the provider apart. */
function modelRefOfRow(row: SessionRow | undefined): string | undefined {
  const model = row?.model;
  if (!model) {
    return undefined;
  }
  if (model.includes("/") || !row?.modelProvider) {
    return model;
  }
  return `${row.modelProvider}/${model}`;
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

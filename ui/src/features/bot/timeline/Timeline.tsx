import { ArrowDown, Clock, MoreHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatDuration } from "../../../domain/bot-status.ts";
import {
  type TimelineEntry,
  normalizeForCompare,
  viewWhileStreaming,
} from "../../../domain/timeline.ts";
import { textOfContent } from "../../../domain/timeline.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import { toSanitizedMarkdownHtml } from "../../../gateway/markdown.ts";
import { useI18n } from "../../../i18n/index.ts";
import type { ChatMessageRow } from "../../../rpc/chat.ts";
import type { HandoffTarget } from "../composer/Composer.tsx";
import { isHandoffTimelineMessage, ReceiverHandoffCard } from "../handoff-cards.tsx";
import { RunActivity } from "../run/RunActivity.tsx";
import { markScroll, recallScroll } from "./scroll-memory.ts";
import { SpeakButton } from "./SpeakButton.tsx";

// The conversation timeline (spec 5.6): history rows as flat markdown replies, the streamed
// reply in a live bubble with a caret, 「加载更早」 on top when more history exists, and a
// scroll container of its own that follows the bottom and never fights the user's scroll-up (a
// 回到底部 button appears once they leave it; a conversation opened again is where it was left,
// spec §14.4). While the history is on its way the place of the first reply is a skeleton —
// never the words of an empty conversation — and a pull the gateway refused says so. §5.11's
// performance rule: the streamed reply's deltas land in THIS component's local buffer (bus
// subscription) and flush once per animation frame — they never pass through the global chat
// store. §7.4: each bubble has a handoff menu (转交给… / 交给总管) that hands that message's text
// to another bot.

/** How far from the bottom the user may be and still be followed. */
const FOLLOW_GAP_PX = 80;

/** The keys that scroll the conversation when focus is inside it. */
const SCROLL_KEYS: ReadonlySet<string> = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

export function Timeline({
  entries,
  sessionKey,
  hasMore,
  loading,
  emptyText,
  topicDivided,
  pending = false,
  handoffTargets,
  coordinatorId,
  onHandoff,
  onCoordinatorHandoff,
  onLoadEarlier,
  onStop,
  retry,
  onRetry,
  failed = false,
  onRetryHistory,
}: {
  entries: TimelineEntry[];
  sessionKey: string;
  hasMore: boolean;
  /** The history is on its way: an empty list is not an empty conversation yet. */
  loading: boolean;
  emptyText: string;
  topicDivided: boolean;
  /** The history pull did not answer: what is on screen is not the conversation (spec §14.4). */
  failed?: boolean;
  /** Try the history pull again; offered with `failed`. */
  onRetryHistory?: () => void;
  /** The bot is working on a reply that has no text yet: show that it is thinking. */
  pending?: boolean;
  /** The OTHER bots, for the per-message handoff menu (§7.4). */
  handoffTargets?: HandoffTarget[];
  /** The 总管's agent id (coordination.get's orchestratorAgentId or the default bot). */
  coordinatorId?: string | null;
  onHandoff?: (toAgentId: string, message: string, quote: string) => void;
  /** 交给总管 (§7.6): a handoff to the coordinator that asks it to dispatch — the request
   *  carries the extra 「请由你来分派」 line, so it is not the plain handoff above. */
  onCoordinatorHandoff?: (message: string, quote: string) => void;
  onLoadEarlier: () => void;
  /** Stops the run of a block (two taps), offered while the run is going. */
  onStop?: () => void;
  /** The user's last message verbatim, when a failed run's 重试 may re-send it. */
  retry?: { text: string } | null;
  onRetry?: (message: string) => void;
}) {
  const { t } = useI18n();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  /** True while the user is away from the bottom; the jump button shows then. */
  const [away, setAway] = useState(false);

  // The streamed reply, buffered locally (see the header comment). The run it belongs to is
  // kept beside it: that run's persisted snapshots are hidden while the bubble stands for them.
  const [streamText, setStreamText] = useState("");
  const [streamRunId, setStreamRunId] = useState<string | null>(null);
  const streamBuffer = useRef("");
  const streamRunRef = useRef<string | null>(null);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const flush = () => {
      rafRef.current = null;
      setStreamText(streamBuffer.current);
      setStreamRunId(streamRunRef.current);
    };
    const schedule = () => {
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(flush);
      }
    };
    streamBuffer.current = "";
    streamRunRef.current = null;
    setStreamText("");
    setStreamRunId(null);
    const off = gatewayEventBus.on("chat", (payload) => {
      const data = (payload ?? {}) as {
        sessionKey?: string;
        state?: string;
        runId?: string;
        message?: { content?: unknown };
      };
      if (data.sessionKey !== sessionKey) {
        return;
      }
      if (data.state === "delta") {
        const text = textOfContent(data.message?.content);
        if (text) {
          streamBuffer.current = text;
          streamRunRef.current = data.runId ?? streamRunRef.current;
          schedule();
        }
        return;
      }
      // final / error / aborted end the stream.
      streamBuffer.current = "";
      streamRunRef.current = null;
      schedule();
    });
    return () => {
      off();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [sessionKey]);

  // The live bubble shows the longest text known for the message on screen: the stream, or the
  // run's newest persisted save when that lands ahead of the throttled stream (the save's row
  // steps aside for the bubble either way — one copy of a reply, never two).
  const view = useMemo(
    () => viewWhileStreaming(entries, streamRunId, streamText),
    [entries, streamRunId, streamText],
  );
  const visible = view.entries;
  const liveText = view.streamText;
  // Something the bot said between two tools belongs to its block once that row lands (spec
  // §14.5); the stream that delivered it steps aside for the block's copy — one copy of any
  // text, whatever lands first.
  const folded =
    streamRunId !== null &&
    liveText !== "" &&
    visible.some(
      (entry) =>
        entry.kind === "activity" &&
        entry.runId === streamRunId &&
        entry.block?.parts.some(
          (part) =>
            part.kind === "text" &&
            normalizeForCompare(part.text) === normalizeForCompare(liveText),
        ),
    );
  const streamShown = folded ? "" : liveText;

  // Follow the bottom unless the USER scrolled away. A scroll event alone is not the user: when
  // a run starts, the step bar and the composer's mode row appear and shrink the viewport, which
  // opens a gap without anyone touching the wheel. Only a wheel, a touch, the scrollbar or a
  // scrolling key hands the position to the user; reaching the bottom takes it back.
  const userHoldsScroll = useRef(false);
  /** Where this conversation was left, until its rows are on screen to scroll to (spec §14.4). */
  const restoreTop = useRef<number | null>(null);

  const measure = () => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }
    const gap = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    const nearBottom = gap < FOLLOW_GAP_PX;
    if (nearBottom) {
      userHoldsScroll.current = false;
    }
    followRef.current = nearBottom || !userHoldsScroll.current;
    setAway(!followRef.current);
    markScroll(sessionKey, { top: viewport.scrollTop, atBottom: followRef.current });
  };

  const handScrollToUser = () => {
    userHoldsScroll.current = true;
  };

  // Another conversation opens where it was left when the reader had left its latest message;
  // read to the end (or never scrolled), it follows to what is newest now (spec §14.4).
  useEffect(() => {
    const mark = recallScroll(sessionKey);
    if (mark && !mark.atBottom) {
      userHoldsScroll.current = true;
      followRef.current = false;
      restoreTop.current = mark.top;
      setAway(true);
    } else {
      userHoldsScroll.current = false;
      followRef.current = true;
      restoreTop.current = null;
      setAway(false);
    }
  }, [sessionKey]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }
    const wanted = restoreTop.current;
    if (wanted !== null) {
      // The place they stopped at exists once the rows do: until the pull lands (or the kept
      // copy does) there is nothing to scroll to.
      if (!loading || entries.length > 0) {
        viewport.scrollTop = wanted;
        restoreTop.current = null;
      }
      return;
    }
    if (followRef.current) {
      // Instant, never smooth: a smooth scroll per frame would lag behind the streaming text.
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [sessionKey, entries, liveText, pending, loading]);

  // The viewport itself changes size (the step bar, the mode row, the phone keyboard): a
  // resize fires no scroll event, so stay pinned from here.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver !== "function") {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (followRef.current) {
        viewport.scrollTop = viewport.scrollHeight;
      }
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  const jumpToLatest = () => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }
    userHoldsScroll.current = false;
    followRef.current = true;
    setAway(false);
    viewport.scrollTop = viewport.scrollHeight;
  };

  // Offered with a refused pull, where nothing or only the last visit's rows are on screen.
  const tryAgain = onRetryHistory ? (
    <button type="button" className="btn" onClick={onRetryHistory}>
      {t("timeline.tryAgain")}
    </button>
  ) : null;

  return (
    <>
      <div
        className="timeline-viewport"
        ref={viewportRef}
        onScroll={measure}
        onWheel={handScrollToUser}
        onTouchMove={handScrollToUser}
        onPointerDown={(event) => {
          // A press on the viewport itself is its scrollbar; the content is its descendants.
          if (event.target === event.currentTarget) {
            handScrollToUser();
          }
        }}
        onKeyDown={(event) => {
          if (SCROLL_KEYS.has(event.key)) {
            handScrollToUser();
          }
        }}
        data-testid="timeline-viewport"
      >
        <div className="timeline" data-testid="timeline">
          {topicDivided ? (
            <div className="timeline__divider" data-testid="topic-divider">
              <span>{t("action.newTopic")}</span>
            </div>
          ) : null}
          {hasMore ? (
            <div className="timeline__earlier">
              <button type="button" className="btn" disabled={loading} onClick={onLoadEarlier}>
                {t("timeline.loadEarlier")}
              </button>
            </div>
          ) : null}
          {failed && (visible.length > 0 || streamShown || pending) ? (
            // What is on screen is the last visit's copy; the newest did not come.
            <div className="timeline__notice" data-testid="timeline-stale" role="status">
              <span>{t("timeline.stale")}</span>
              {tryAgain}
            </div>
          ) : null}
          {visible.length === 0 && !streamShown && !pending ? (
            loading ? (
              <div
                className="timeline__waiting"
                data-testid="timeline-loading"
                role="status"
                aria-label={t("timeline.loading")}
              >
                <span />
                <span />
                <span />
                <span />
                <span />
              </div>
            ) : failed ? (
              <div className="timeline__empty" data-testid="timeline-failed">
                <p>{t("timeline.failed")}</p>
                {tryAgain}
              </div>
            ) : (
              <p className="timeline__empty">{emptyText}</p>
            )
          ) : null}
          {visible.map((entry, index) =>
            entry.kind === "message" ? (
              // The brief lands in B's session as the user turn (spec §7.3 step 3), so the
              // receiver card replaces the marker message regardless of its role.
              isHandoffTimelineMessage(entry.text) ? (
                <ReceiverHandoffCard
                  key={entry.messageId ?? `${entry.at}-${index}`}
                  text={entry.text}
                />
              ) : (
                <MessageBubble
                  key={entry.messageId ?? `${entry.at}-${index}`}
                  entry={entry}
                  handoffTargets={handoffTargets ?? []}
                  coordinatorId={coordinatorId}
                  onHandoff={onHandoff ?? (() => {})}
                  onCoordinatorHandoff={onCoordinatorHandoff}
                />
              )
            ) : (
              <RunActivity
                key={entry.runId}
                entry={entry}
                retry={retry}
                onRetry={onRetry}
                onStop={onStop}
                streaming={streamRunId === entry.runId && liveText !== ""}
              />
            ),
          )}
          {streamShown ? (
            <div
              className="bubble bubble--assistant bubble--streaming"
              data-testid="streaming-bubble"
            >
              <div
                className="bubble__markdown"
                dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(streamShown) }}
              />
            </div>
          ) : null}
          {pending && !streamShown ? (
            <div
              className="timeline__typing"
              role="status"
              aria-label={t("timeline.thinking")}
              data-testid="timeline-typing"
            >
              <span aria-hidden="true" />
              <span aria-hidden="true" />
              <span aria-hidden="true" />
            </div>
          ) : null}
          <div className="timeline__bottom" aria-hidden="true" />
        </div>
      </div>
      {away ? (
        <button
          type="button"
          className="timeline__jump"
          aria-label={t("timeline.scrollToBottom")}
          data-testid="scroll-to-bottom"
          onClick={jumpToLatest}
        >
          <ArrowDown aria-hidden="true" />
          <span className="timeline__jump-dot" aria-hidden="true" />
        </button>
      ) : null}
    </>
  );
}

function MessageBubble({
  entry,
  handoffTargets,
  coordinatorId,
  onHandoff,
  onCoordinatorHandoff,
}: {
  entry: TimelineEntry & { kind: "message" };
  handoffTargets: HandoffTarget[];
  coordinatorId?: string | null;
  onHandoff: (toAgentId: string, message: string, quote: string) => void;
  onCoordinatorHandoff?: (message: string, quote: string) => void;
}) {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const failed = entry.failed;
  const text = failed ? t("timeline.failedNotice") : entry.text;
  const coordinator = coordinatorId
    ? handoffTargets.find((target) => target.id === coordinatorId)
    : undefined;
  // What a reply offers once it is on the page: read it aloud, hand it to another bot.
  const canSpeak = entry.role === "assistant" && !failed && Boolean(entry.text);
  const canHandoff = entry.role === "assistant" && handoffTargets.length > 0 && Boolean(entry.text);
  // A turn that left no work to show says how long it took on its reply (spec §14.5); under a
  // second is noise.
  const duration =
    entry.durationMs !== undefined && entry.durationMs >= 1000
      ? formatDuration(entry.durationMs, t)
      : "";
  return (
    <div
      className={`bubble bubble--${entry.role}${failed ? " bubble--failed" : ""}`}
      data-role={entry.role}
      data-pending={entry.pending ? "true" : undefined}
      data-testid={entry.role === "user" ? "user-bubble" : "assistant-bubble"}
    >
      <div
        className="bubble__markdown"
        dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(text) }}
      />
      {canSpeak || canHandoff || duration ? (
        <div className="bubble__footer">
          {canSpeak ? <SpeakButton text={entry.text} /> : null}
          {canHandoff ? (
            <span className="bubble__actions">
              <button
                type="button"
                className="bubble__menu-toggle touch-hit"
                aria-label={t("handoff.menuLabel")}
                aria-expanded={menuOpen}
                data-testid="bubble-handoff-toggle"
                onClick={() => setMenuOpen((open) => !open)}
              >
                <MoreHorizontal aria-hidden="true" />
              </button>
              {menuOpen ? (
                <span className="bubble__menu" role="menu" data-testid="bubble-handoff-menu">
                  {coordinator ? (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid="handoff-menu-coordinator"
                      onClick={() => {
                        setMenuOpen(false);
                        if (onCoordinatorHandoff) {
                          onCoordinatorHandoff(t("handoff.forMessage"), entry.text.slice(0, 4000));
                          return;
                        }
                        onHandoff(
                          coordinator.id,
                          t("handoff.forMessage"),
                          entry.text.slice(0, 4000),
                        );
                      }}
                    >
                      {t("handoff.menuCoordinator")}
                    </button>
                  ) : null}
                  {handoffTargets
                    .filter((target) => target.id !== coordinatorId)
                    .map((target) => (
                      <button
                        key={target.id}
                        type="button"
                        role="menuitem"
                        data-testid={`handoff-menu-${target.id}`}
                        onClick={() => {
                          setMenuOpen(false);
                          onHandoff(target.id, t("handoff.forMessage"), entry.text.slice(0, 4000));
                        }}
                      >
                        {t("handoff.menuHandoff", { name: target.name })}
                      </button>
                    ))}
                </span>
              ) : null}
            </span>
          ) : null}
          {duration ? (
            <span className="bubble__time" data-testid="bubble-time">
              <Clock aria-hidden="true" />
              {duration}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Rows → entries for the tests and the page (no runs; the page interleaves via timelineOf). */
export function rowsToEntries(rows: ChatMessageRow[]): TimelineEntry[] {
  return rows.map((row, index) => ({
    kind: "message" as const,
    role: row.role === "user" ? ("user" as const) : ("assistant" as const),
    text: textOfContent(row.content),
    at: row.timestamp ?? index,
    messageId: row.messageId ?? null,
    failed: false,
  }));
}

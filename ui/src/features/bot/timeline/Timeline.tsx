import { ArrowDown, Clock } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CONNECTION_LOST_EVENT } from "../../../app/gateway-connection.ts";
import { MarkdownView } from "../../../components/MarkdownView.tsx";
import { formatDuration } from "../../../domain/bot-status.ts";
import { applyChatDelta, createStreamRepairer } from "../../../domain/stream-delta.ts";
import { afterRemarks, type TimelineEntry, viewWhileStreaming } from "../../../domain/timeline.ts";
import { textOfContent } from "../../../domain/timeline.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import { useI18n } from "../../../i18n/index.ts";
import type { ChatMessageRow } from "../../../rpc/chat.ts";
import { isHandoffTimelineMessage, ReceiverHandoffCard } from "../handoff-cards.tsx";
import { RunActivity } from "../run/RunActivity.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { EditButton } from "./EditButton.tsx";
import { RegenerateButton } from "./RegenerateButton.tsx";
import { hasReplyMeta, ReplyMetaDetails, ReplyMetaLine } from "./ReplyMeta.tsx";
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
// store. A 【转交】 brief already in a transcript (handoffs were retired 2026-12-22) still
// renders as the card that names the bot it came from.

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
  onLoadEarlier,
  onStop,
  retry,
  onRetry,
  regenerate,
  edit,
  onEdit,
  failed = false,
  onRetryHistory,
  onStreamGap,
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
  onLoadEarlier: () => void;
  /** Stops the run of a block (two taps), offered while the run is going. */
  onStop?: () => void;
  /** The user's last message verbatim, when a failed run's 重试 may re-send it. */
  retry?: { text: string } | null;
  onRetry?: (message: string) => void;
  /**
   * The user's words of the turn the last reply answered, when that reply's 重新生成 may send
   * them again (chat-parity C1) — null while a run is on. Goes out by `onRetry`, the road a
   * failed turn's 重试 takes.
   */
  regenerate?: { text: string } | null;
  /**
   * The words of the last message the user sent, when its 编辑 may hand them back (chat-parity
   * C2) — null while a run is on. The page fills the composer through `onEdit`; nothing goes out
   * until the user sends.
   */
  edit?: { text: string } | null;
  onEdit?: (text: string) => void;
  /**
   * The words a run's reply has shown so far, asked for when a frame of its stream was
   * dropped (`chat.snapshot`); null when the run is over.
   */
  onStreamGap?: (runId: string) => Promise<string | null>;
}) {
  const { t } = useI18n();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  // The latest asker, for a handler that outlives the prop's render.
  const onStreamGapRef = useRef(onStreamGap);
  onStreamGapRef.current = onStreamGap;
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
    // A frame of the stream was dropped (the gateway skips a slow socket's frames): the words
    // come from the gateway, and the stream goes on from them (domain/stream-delta.ts).
    const repairer = createStreamRepairer<string>({
      ask: (runId) => onStreamGapRef.current?.(runId) ?? Promise.resolve(null),
      onText: (runId, text) => {
        if (streamRunRef.current !== runId) {
          return;
        }
        streamBuffer.current = text;
        schedule();
      },
    });
    streamBuffer.current = "";
    streamRunRef.current = null;
    setStreamText("");
    setStreamRunId(null);
    const off = gatewayEventBus.on("chat", (payload) => {
      const data = (payload ?? {}) as {
        sessionKey?: string;
        state?: string;
        runId?: string;
        delta?: { from: number; text: string };
        message?: { content?: unknown };
      };
      if (data.sessionKey !== sessionKey) {
        return;
      }
      if (data.state === "delta") {
        // The reply of another run does not grow out of this one's words.
        const runId = data.runId ?? streamRunRef.current;
        const shown = runId === streamRunRef.current ? streamBuffer.current : "";
        const applied = applyChatDelta(shown, data);
        if (applied.gap) {
          // Another run's frame while the previous run's words are still on screen (its first
          // frame can be dropped like any other): those words are not this reply's, and go.
          if (runId !== streamRunRef.current) {
            streamBuffer.current = "";
            schedule();
          }
          streamRunRef.current = runId;
          if (runId) {
            void repairer.repair(runId);
          }
          return;
        }
        if (applied.text !== streamBuffer.current || runId !== streamRunRef.current) {
          streamBuffer.current = applied.text;
          streamRunRef.current = runId;
          schedule();
        }
        return;
      }
      // final / error / aborted end the stream.
      repairer.reset();
      streamBuffer.current = "";
      streamRunRef.current = null;
      schedule();
    });
    // The socket that carried the stream is gone: no last frame of it will come. The reply
    // stands as what the gateway saved of it, and a frame of the same run after the reconnect
    // opens the bubble again — a delta of a `chat-deltas` connection names an offset the page
    // is behind, and the gateway's words come in place of it. Found 2026-12-27: the
    // half-written reply stayed on screen for good, caret blinking, over the re-pulled rows.
    const offLost = gatewayEventBus.on(CONNECTION_LOST_EVENT, () => {
      repairer.reset();
      streamBuffer.current = "";
      streamRunRef.current = null;
      schedule();
    });
    return () => {
      off();
      offLost();
      repairer.reset();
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
  // Something the bot said between tools belongs to its block once that row lands (spec §14.5).
  // The gateway's stream opens with those words — it glues a run's words together — so they
  // come off the live text: the block says them, the bubble says what comes after (found
  // 2026-12-26: the bubble said them a second time, above the reply).
  const remarks = visible.flatMap((entry) =>
    entry.kind === "activity" && entry.runId === streamRunId
      ? (entry.block?.parts ?? []).flatMap((part) => (part.kind === "text" ? [part.text] : []))
      : [],
  );
  const streamShown = afterRemarks(liveText, remarks);

  // A row keeps its element when earlier rows land above it — the 「加载更早」 anchor holds that
  // element — so a key says what the row is, never where it stands in the list.
  const rowKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return visible.map((entry) => {
      const base =
        entry.kind === "message" ? (entry.messageId ?? `m-${entry.role}-${entry.at}`) : entry.runId;
      // Two rows that are the same thing to the last detail (one run named twice): the later
      // one is told apart by its order, which never changes among equals.
      const before = seen.get(base) ?? 0;
      seen.set(base, before + 1);
      return before === 0 ? base : `${base}#${before}`;
    });
  }, [visible]);

  // Follow the bottom unless the USER scrolled away. A scroll event alone is not the user: when
  // a run starts, the step bar and the composer's mode row appear and shrink the viewport, which
  // opens a gap without anyone touching the wheel. Only a wheel, a touch, the scrollbar or a
  // scrolling key hands the position to the user; reaching the bottom takes it back.
  const userHoldsScroll = useRef(false);
  /** Where this conversation was left, until its rows are on screen to scroll to (spec §14.4). */
  const restoreTop = useRef<number | null>(null);

  /** The row 「加载更早」 was pressed on — the first one in view — and where it stands in the
   *  viewport, plus how many rows there were: the rows that land above leave it exactly there. */
  const earlierAnchor = useRef<{ row: Element; top: number; rows: number } | null>(null);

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
    // While a pull for earlier rows is out, the reader may go on reading: where the anchored
    // row is NOW is where it stays.
    const anchor = earlierAnchor.current;
    if (anchor && anchor.row.isConnected) {
      anchor.top = anchor.row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    }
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

  const loadEarlier = () => {
    const viewport = viewportRef.current;
    const timeline = viewport?.firstElementChild;
    if (viewport && timeline) {
      const top = viewport.getBoundingClientRect().top;
      // The first row in view under the button (the button itself sits at the very top).
      const row = Array.from(timeline.children).find(
        (child) =>
          !child.classList.contains("timeline__earlier") &&
          child.getBoundingClientRect().bottom > top + 2,
      );
      if (row) {
        earlierAnchor.current = {
          row,
          top: row.getBoundingClientRect().top - top,
          rows: timeline.children.length,
        };
      }
    }
    // Asking for what came before the top of the page is reading THERE, not at the end. A
    // wheel, a touch or a key hands the position to the reader; the position this click was
    // made from may have been reached another way (a focus scroll), and the rows that land
    // pulled such a reader to the bottom (review 2026-12-23, seen live).
    userHoldsScroll.current = true;
    followRef.current = false;
    setAway(true);
    onLoadEarlier();
  };

  useLayoutEffect(() => {
    const anchor = earlierAnchor.current;
    const viewport = viewportRef.current;
    if (!anchor) {
      return;
    }
    if (!viewport) {
      earlierAnchor.current = null;
      return;
    }
    // The pull landed (rows were added) or the row is gone (another conversation): put the row
    // back where it was, once, before the browser paints.
    const rows = viewport.firstElementChild?.children.length ?? 0;
    if (rows === anchor.rows && anchor.row.isConnected) {
      return;
    }
    earlierAnchor.current = null;
    if (anchor.row.isConnected) {
      viewport.scrollTop +=
        anchor.row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.top;
    }
  }, [visible]);

  // Offered with a refused pull, where nothing or only the last visit's rows are on screen.
  const tryAgain = onRetryHistory ? (
    <button type="button" className="btn" onClick={onRetryHistory}>
      {t("timeline.tryAgain")}
    </button>
  ) : null;

  // 编辑 goes on the last message the user sent, and only while nothing is on its way: those
  // are the words the box is filled with, and the bubble they are on has to say exactly them
  // (the page reads the words off the gateway's rows; a bubble that says something else is not
  // that message). chat-parity C2.
  const editText = edit?.text.trim() ?? "";
  const lastUserIndex = visible.findLastIndex(
    (entry) => entry.kind === "message" && entry.role === "user",
  );
  const editIndex = editText && onEdit && !pending && !streamShown ? lastUserIndex : -1;
  const editAsked = onEdit ?? (() => {});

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
              <button
                type="button"
                className="btn"
                disabled={loading}
                data-testid="timeline-load-earlier"
                onClick={loadEarlier}
              >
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
              // The brief landed in B's session as the user turn, so the card replaces the
              // marker message regardless of its role.
              isHandoffTimelineMessage(entry.text) ? (
                <ReceiverHandoffCard key={rowKeys[index]} text={entry.text} />
              ) : (
                <MessageBubble
                  key={rowKeys[index]}
                  entry={entry}
                  // 重新生成 on the last reply only, and only while nothing is on its way:
                  // the reply has to be the last thing said.
                  onRegenerate={
                    regenerate?.text &&
                    onRetry &&
                    index === visible.length - 1 &&
                    !pending &&
                    !streamShown
                      ? () => onRetry(regenerate.text)
                      : undefined
                  }
                  onEdit={
                    index === editIndex && entry.text.trim() === editText
                      ? () => editAsked(editText)
                      : undefined
                  }
                />
              )
            ) : (
              <RunActivity
                key={rowKeys[index]}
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
              // 读屏播报 (chat-parity C8): the reply as it streams is a polite log region, read as
              // it comes. It is this bubble and nothing else — the dots above keep their own
              // `status`, and the stored row that takes the bubble's place is plain, so the reply
              // is not announced twice. Measured with the accessibility tree forced on: the two
              // attributes cost the page nothing (Timeline.live.test.tsx).
              role="log"
              aria-live="polite"
            >
              {/* Typeset a block at a time: the blocks that are done keep their nodes while the
                  last one is written (components/MarkdownView.tsx). */}
              <MarkdownView text={streamShown} live />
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
  onRegenerate,
  onEdit,
}: {
  entry: TimelineEntry & { kind: "message" };
  /** Ask this reply's turn again; the timeline hands it to the last reply only (chat-parity C1). */
  onRegenerate?: () => void;
  /** Take this message's words back into the box; the timeline hands it to the user's last message only (chat-parity C2). */
  onEdit?: () => void;
}) {
  const { t } = useI18n();
  const failed = entry.failed;
  const text = failed ? t("timeline.failedNotice") : entry.text;
  // What a message offers once it is on the page: a reply — read it aloud, copy its own words,
  // and on the last one ask its turn again; the user's last one — 编辑.
  const canSpeak = entry.role === "assistant" && !failed && Boolean(entry.text);
  const canCopy = canSpeak;
  const regenerate = canSpeak ? onRegenerate : undefined;
  const edit = entry.role === "user" && !failed && !entry.pending ? onEdit : undefined;
  // A turn that left no work to show says how long it took on its reply (spec §14.5); under a
  // second is noise.
  const duration =
    entry.durationMs !== undefined && entry.durationMs >= 1000
      ? formatDuration(entry.durationMs, t)
      : "";
  // The reply's ⓘ (operator 2026-12-25): the details fold out under the footer while it is on.
  const [metaOpen, setMetaOpen] = useState(false);
  const meta = entry.role === "assistant" && hasReplyMeta(entry.meta) ? entry.meta : null;
  return (
    <div
      className={`bubble bubble--${entry.role}${failed ? " bubble--failed" : ""}`}
      data-role={entry.role}
      data-pending={entry.pending ? "true" : undefined}
      data-testid={entry.role === "user" ? "user-bubble" : "assistant-bubble"}
    >
      <MarkdownView text={text} />
      {canSpeak || duration || meta || regenerate || edit ? (
        <>
          <div className="bubble__footer">
            {canCopy ? <CopyButton text={entry.text} /> : null}
            {canSpeak ? <SpeakButton text={entry.text} /> : null}
            {regenerate ? <RegenerateButton onClick={regenerate} /> : null}
            {edit ? <EditButton onClick={edit} /> : null}
            {duration ? (
              <span className="bubble__time" data-testid="bubble-time">
                <Clock aria-hidden="true" />
                {duration}
              </span>
            ) : null}
            {meta ? (
              <ReplyMetaLine
                meta={meta}
                open={metaOpen}
                onToggle={() => setMetaOpen((value) => !value)}
              />
            ) : null}
          </div>
          {meta && metaOpen ? <ReplyMetaDetails meta={meta} /> : null}
        </>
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

import { useEffect, useRef, useState } from "react";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import { textOfContent } from "../../../domain/timeline.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import { toSanitizedMarkdownHtml } from "../../../gateway/markdown.ts";
import { useI18n } from "../../../i18n/index.ts";
import type { ChatMessageRow } from "../../../rpc/chat.ts";
import { RunActivity } from "../run/RunActivity.tsx";
import { SpeakButton } from "./SpeakButton.tsx";

// The conversation timeline (spec 5.6): history rows as markdown bubbles, the streamed reply in
// a live bubble, 「加载更早」 on top when more history exists, and follow-the-bottom scrolling
// that never fights the user's scroll-up. §5.11's performance rule: the streamed reply's deltas
// land in THIS component's local buffer (bus subscription) and flush once per animation frame —
// they never pass through the global chat store.

export function Timeline({
  entries,
  sessionKey,
  hasMore,
  loading,
  emptyText,
  topicDivided,
  onLoadEarlier,
  retry,
  onRetry,
}: {
  entries: TimelineEntry[];
  sessionKey: string;
  hasMore: boolean;
  loading: boolean;
  emptyText: string;
  topicDivided: boolean;
  onLoadEarlier: () => void;
  /** The user's last message verbatim, when a failed run's 重试 may re-send it. */
  retry?: { text: string } | null;
  onRetry?: (message: string) => void;
}) {
  const { t } = useI18n();
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);

  // The streamed reply, buffered locally (see the header comment).
  const [streamText, setStreamText] = useState("");
  const streamBuffer = useRef("");
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const flush = () => {
      rafRef.current = null;
      setStreamText(streamBuffer.current);
    };
    const schedule = () => {
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(flush);
      }
    };
    streamBuffer.current = "";
    setStreamText("");
    const off = gatewayEventBus.on("chat", (payload) => {
      const data = (payload ?? {}) as {
        sessionKey?: string;
        state?: string;
        message?: { content?: unknown };
      };
      if (data.sessionKey !== sessionKey) {
        return;
      }
      if (data.state === "delta") {
        const text = textOfContent(data.message?.content);
        if (text) {
          streamBuffer.current = text;
          schedule();
        }
        return;
      }
      // final / error / aborted end the stream.
      streamBuffer.current = "";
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

  // Follow the bottom while the user is near it; leave them alone once they scroll up.
  useEffect(() => {
    const container = bottomRef.current?.parentElement;
    if (!container) {
      return;
    }
    const onScroll = () => {
      const gap = container.scrollHeight - container.scrollTop - container.clientHeight;
      followRef.current = gap < 80;
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => container.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const container = bottomRef.current?.parentElement;
    if (container && followRef.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [entries, streamText]);

  return (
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
      {entries.length === 0 && !streamText ? <p className="timeline__empty">{emptyText}</p> : null}
      {entries.map((entry, index) =>
        entry.kind === "message" ? (
          <MessageBubble key={entry.messageId ?? `${entry.at}-${index}`} entry={entry} />
        ) : (
          <RunActivity key={entry.runId} entry={entry} retry={retry} onRetry={onRetry} />
        ),
      )}
      {streamText ? (
        <div className="bubble bubble--assistant bubble--streaming" data-testid="streaming-bubble">
          <div
            className="bubble__markdown"
            dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(streamText) }}
          />
        </div>
      ) : null}
      <div ref={bottomRef} aria-hidden className="timeline__bottom" />
    </div>
  );
}

function MessageBubble({ entry }: { entry: TimelineEntry & { kind: "message" } }) {
  const { t } = useI18n();
  const failed = entry.failed;
  const text = failed ? t("timeline.failedNotice") : entry.text;
  return (
    <div
      className={`bubble bubble--${entry.role}${failed ? " bubble--failed" : ""}`}
      data-role={entry.role}
      data-testid={entry.role === "user" ? "user-bubble" : "assistant-bubble"}
    >
      <div
        className="bubble__markdown"
        dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(text) }}
      />
      {entry.role === "assistant" && !failed && entry.text ? (
        <SpeakButton text={entry.text} />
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

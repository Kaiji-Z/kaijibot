import { useEffect, useRef, useState } from "react";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import { textOfContent } from "../../../domain/timeline.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import { toSanitizedMarkdownHtml } from "../../../gateway/markdown.ts";
import { useI18n } from "../../../i18n/index.ts";
import type { ChatMessageRow } from "../../../rpc/chat.ts";
import type { HandoffTarget } from "../composer/Composer.tsx";
import { isHandoffTimelineMessage, ReceiverHandoffCard } from "../handoff-cards.tsx";
import { RunActivity } from "../run/RunActivity.tsx";
import { SpeakButton } from "./SpeakButton.tsx";

// The conversation timeline (spec 5.6): history rows as markdown bubbles, the streamed reply in
// a live bubble, 「加载更早」 on top when more history exists, and follow-the-bottom scrolling
// that never fights the user's scroll-up. §5.11's performance rule: the streamed reply's deltas
// land in THIS component's local buffer (bus subscription) and flush once per animation frame —
// they never pass through the global chat store. §7.4: each bubble has a handoff menu
// (转交给… / 交给总管) that hands that message's text to another bot.

export function Timeline({
  entries,
  sessionKey,
  hasMore,
  loading,
  emptyText,
  topicDivided,
  handoffTargets,
  coordinatorId,
  onHandoff,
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
  /** The OTHER bots, for the per-message handoff menu (§7.4). */
  handoffTargets?: HandoffTarget[];
  /** The 总管's agent id (coordination.get's orchestratorAgentId or the default bot). */
  coordinatorId?: string | null;
  onHandoff?: (toAgentId: string, message: string, quote: string) => void;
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
            />
          )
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

function MessageBubble({
  entry,
  handoffTargets,
  coordinatorId,
  onHandoff,
}: {
  entry: TimelineEntry & { kind: "message" };
  handoffTargets: HandoffTarget[];
  coordinatorId?: string | null;
  onHandoff: (toAgentId: string, message: string, quote: string) => void;
}) {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const failed = entry.failed;
  const text = failed ? t("timeline.failedNotice") : entry.text;
  const coordinator = coordinatorId
    ? handoffTargets.find((target) => target.id === coordinatorId)
    : undefined;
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
      {entry.role === "assistant" && handoffTargets.length > 0 && entry.text ? (
        <span className="bubble__actions">
          <button
            type="button"
            className="bubble__menu-toggle"
            aria-label={t("handoff.menuLabel")}
            aria-expanded={menuOpen}
            data-testid="bubble-handoff-toggle"
            onClick={() => setMenuOpen((open) => !open)}
          >
            ⋯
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
                    onHandoff(coordinator.id, t("handoff.forMessage"), entry.text.slice(0, 4000));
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

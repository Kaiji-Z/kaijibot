import { createHash } from "node:crypto";
import { logTypingFailure } from "kaijibot/plugin-sdk/channel-feedback";
import { createChannelReplyPipeline } from "kaijibot/plugin-sdk/channel-reply-pipeline";
import {
  resolveSendableOutboundReplyParts,
  resolveTextChunksWithFallback,
  sendMediaWithLeadingCaption,
} from "kaijibot/plugin-sdk/reply-payload";
import { resolveFeishuRuntimeAccount } from "./accounts.js";
import { sanitizeTextForCard } from "./card-error.js";
import { createFeishuClient } from "./client.js";
import { sendMediaFeishu } from "./media.js";
import type { MentionTarget } from "./mention.js";
import { buildMentionedCardContent } from "./mention.js";
import { UnavailableGuard } from "./message-unavailable.js";
import {
  createProgressTracker,
  DEFAULT_PROGRESS_DELAY_SECONDS,
  PROGRESS_TICK_INTERVAL_MS,
  type ProgressItemEvent,
  type ProgressTracker,
} from "./progress-tracker.js";
import {
  createReplyPrefixContext,
  type ClawdbotConfig,
  type OutboundIdentity,
  type ReplyPayload,
  type RuntimeEnv,
} from "./reply-dispatcher-runtime-api.js";
import { getFeishuRuntime } from "./runtime.js";
import { sendMessageFeishu, sendStructuredCardFeishu, type CardHeaderConfig } from "./send.js";
import { FeishuStreamingSession, mergeStreamingText } from "./streaming-card.js";
import { resolveReceiveIdType } from "./targets.js";
import { addTypingIndicator, removeTypingIndicator, type TypingIndicatorState } from "./typing.js";

/** Detect if text contains markdown elements that benefit from card rendering */
function shouldUseCard(text: string): boolean {
  return /```[\s\S]*?```/.test(text) || /\|.+\|[\r\n]+\|[-:| ]+\|/.test(text);
}

/** Maximum age (ms) for a message to receive a typing indicator reaction.
 * Messages older than this are likely replays after context compaction (#30418). */
const TYPING_INDICATOR_MAX_AGE_MS = 2 * 60_000;
const MS_EPOCH_MIN = 1_000_000_000_000;

function normalizeEpochMs(timestamp: number | undefined): number | undefined {
  if (!Number.isFinite(timestamp) || timestamp === undefined || timestamp <= 0) {
    return undefined;
  }
  // Defensive normalization: some payloads use seconds, others milliseconds.
  // Values below 1e12 are treated as epoch-seconds.
  return timestamp < MS_EPOCH_MIN ? timestamp * 1000 : timestamp;
}

/** Build a card header from agent identity config. */
function resolveCardHeader(
  agentId: string,
  identity: OutboundIdentity | undefined,
): CardHeaderConfig {
  const name = identity?.name?.trim() || agentId;
  const emoji = identity?.emoji?.trim();
  return {
    title: emoji ? `${emoji} ${name}` : name,
    template: identity?.theme ?? "blue",
  };
}

/** Lowercase, emoji-free, whitespace-collapsed form used to compare reply texts. */
function normalizeReplyTextForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/\p{Emoji_Presentation}|\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Shortest text that may count as "already shown" by containment; anything shorter
 *  must equal the whole card text, so a brief "好的" is never swallowed. */
const MIN_SHOWN_TEXT_LENGTH = 10;

function isTextShownInCard(text: string, shownCardText: string): boolean {
  if (!shownCardText) {
    return false;
  }
  const needle = normalizeReplyTextForMatch(text);
  if (!needle) {
    return false;
  }
  const shown = normalizeReplyTextForMatch(shownCardText);
  return needle.length < MIN_SHOWN_TEXT_LENGTH ? needle === shown : shown.includes(needle);
}

/** Short stable fingerprint of a reply text, to trace one content across deliveries. */
function fingerprintReplyText(text: string): string {
  return createHash("sha1").update(normalizeReplyTextForMatch(text)).digest("hex").slice(0, 10);
}

/**
 * The `Think` segment of a card note: the level the run started at while it
 * streams, and once the run is over the level the answer was produced at —
 * `start→final` when the run moved (in-run escalation), else just the level.
 */
function resolveThinkNote(prefixCtx: {
  thinkingLevel?: string;
  thinkLevelFinal?: string;
}): string | undefined {
  const start = prefixCtx.thinkingLevel;
  const final = prefixCtx.thinkLevelFinal;
  if (final === undefined) {
    return start;
  }
  return start === undefined || start === final ? final : `${start}→${final}`;
}

/** Build a card note footer from agent identity and model context. */
function resolveCardNote(
  agentId: string,
  identity: OutboundIdentity | undefined,
  prefixCtx: {
    model?: string;
    provider?: string;
    thinkingLevel?: string;
    thinkLevelFinal?: string;
  },
): string {
  const name = identity?.name?.trim() || agentId;
  const parts: string[] = [`Agent: ${name}`];
  if (prefixCtx.model) {
    parts.push(`Model: ${prefixCtx.model}`);
  }
  if (prefixCtx.provider) {
    parts.push(`Provider: ${prefixCtx.provider}`);
  }
  const think = resolveThinkNote(prefixCtx);
  if (think) {
    parts.push(`Think: ${think}`);
  }
  return parts.join(" | ");
}

export type CreateFeishuReplyDispatcherParams = {
  cfg: ClawdbotConfig;
  agentId: string;
  runtime: RuntimeEnv;
  chatId: string;
  allowReasoningPreview?: boolean;
  replyToMessageId?: string;
  /** When true, preserve typing indicator on reply target but send messages without reply metadata */
  skipReplyToInMessages?: boolean;
  replyInThread?: boolean;
  /** True when inbound message is already inside a thread/topic context */
  threadReply?: boolean;
  rootId?: string;
  mentionTargets?: MentionTarget[];
  accountId?: string;
  identity?: OutboundIdentity;
  /** Epoch ms when the inbound message was created. Used to suppress typing
   *  indicators on old/replayed messages after context compaction (#30418). */
  messageCreateTimeMs?: number;
};

export function createFeishuReplyDispatcher(params: CreateFeishuReplyDispatcherParams) {
  const core = getFeishuRuntime();
  const {
    cfg,
    agentId,
    chatId,
    replyToMessageId,
    skipReplyToInMessages,
    replyInThread,
    threadReply,
    rootId,
    mentionTargets,
    accountId,
    identity,
  } = params;
  const sendReplyToMessageId = skipReplyToInMessages ? undefined : replyToMessageId;
  const threadReplyMode = threadReply === true;
  const effectiveReplyInThread = threadReplyMode ? true : replyInThread;
  const account = resolveFeishuRuntimeAccount({ cfg, accountId });
  const prefixContext = createReplyPrefixContext({ cfg, agentId });

  let typingState: TypingIndicatorState | null = null;
  /** Remove the typing reaction. Shared by typing.stop and the progress-card handoff. */
  const removeTypingReaction = async () => {
    if (!typingState) {
      return;
    }
    await removeTypingIndicator({
      cfg,
      state: typingState,
      accountId,
      runtime: params.runtime,
    });
    typingState = null;
  };
  const { typingCallbacks } = createChannelReplyPipeline({
    cfg,
    agentId,
    channel: "feishu",
    accountId,
    typing: {
      start: async () => {
        // Check if typing indicator is enabled (default: true)
        if (!(account.config.typingIndicator ?? true)) {
          return;
        }
        // Once the progress card is live it supersedes the reaction indicator.
        // Keep the reaction off while the card is active; if the card goes away
        // (aborted/unavailable), typing starts again on the next tool event.
        if (progressActive && streaming?.isActive()) {
          return;
        }
        if (!replyToMessageId) {
          return;
        }
        // Skip typing indicator for old messages — likely replays after context
        // compaction that would flood users with stale notifications (#30418).
        const messageCreateTimeMs = normalizeEpochMs(params.messageCreateTimeMs);
        if (
          messageCreateTimeMs !== undefined &&
          Date.now() - messageCreateTimeMs > TYPING_INDICATOR_MAX_AGE_MS
        ) {
          return;
        }
        // Feishu reactions persist until explicitly removed, so skip keepalive
        // re-adds when a reaction already exists. Re-adding the same emoji
        // triggers a new push notification for every call (#28660).
        if (typingState?.reactionId) {
          return;
        }
        typingState = await addTypingIndicator({
          cfg,
          messageId: replyToMessageId,
          accountId,
          runtime: params.runtime,
        });
      },
      stop: removeTypingReaction,
      onStartError: (err) =>
        logTypingFailure({
          log: (message) => params.runtime.log?.(message),
          channel: "feishu",
          action: "start",
          error: err,
        }),
      onStopError: (err) =>
        logTypingFailure({
          log: (message) => params.runtime.log?.(message),
          channel: "feishu",
          action: "stop",
          error: err,
        }),
    },
  });

  const textChunkLimit = core.channel.text.resolveTextChunkLimit(cfg, "feishu", accountId, {
    fallbackLimit: 4000,
  });
  const chunkMode = core.channel.text.resolveChunkMode(cfg, "feishu");
  const tableMode = core.channel.text.resolveMarkdownTableMode({ cfg, channel: "feishu" });
  const renderMode = account.config?.renderMode ?? "auto";
  // Card streaming may miss thread affinity in topic contexts; use direct replies there.
  const streamingEnabled =
    !threadReplyMode && account.config?.streaming !== false && renderMode !== "raw";
  const reasoningPreviewEnabled = streamingEnabled && params.allowReasoningPreview === true;
  // Long-task progress panel: engages on the streaming card once the run is
  // older than the threshold and at least one work item has been observed.
  // Quick replies never reach the threshold, so they show no progress UI.
  const progressEnabled = streamingEnabled && (account.config.progressIndicator ?? true);
  const progressTracker: ProgressTracker | null = progressEnabled
    ? createProgressTracker({
        thresholdMs:
          (account.config.progressIndicatorDelaySeconds ?? DEFAULT_PROGRESS_DELAY_SECONDS) * 1000,
      })
    : null;
  let progressActive = false;
  let progressTicker: ReturnType<typeof setInterval> | null = null;

  let streaming: FeishuStreamingSession | null = null;
  let streamText = "";
  let lastPartial = "";
  let reasoningText = "";
  const deliveredFinalTexts = new Set<string>();
  /** Answer text the streaming cards of the current reply have shown when they closed. */
  let shownCardText = "";
  let partialUpdateQueue: Promise<void> = Promise.resolve();
  let streamingStartPromise: Promise<void> | null = null;
  type StreamTextUpdateMode = "snapshot" | "delta";

  const guard = new UnavailableGuard({
    replyToMessageId,
    getCardMessageId: () => streaming?.getMessageId() ?? null,
    onTerminate: () => {
      if (streaming?.isActive()) {
        streaming.abort("unavailable");
      }
      streaming = null;
      streamingStartPromise = null;
      stopProgressTicker();
    },
  });

  const formatReasoningPrefix = (thinking: string): string => {
    if (!thinking) {
      return "";
    }
    const withoutLabel = thinking.replace(/^Reasoning:\n/, "");
    const plain = withoutLabel.replace(/^_(.*)_$/gm, "$1");
    const lines = plain.split("\n").map((line) => `> ${line}`);
    return `> 💭 **Thinking**\n${lines.join("\n")}`;
  };

  const buildCombinedStreamText = (thinking: string, answer: string): string => {
    const parts: string[] = [];
    if (thinking) {
      parts.push(formatReasoningPrefix(thinking));
    }
    if (thinking && answer) {
      parts.push("\n\n---\n\n");
    }
    if (answer) {
      parts.push(answer);
    }
    return parts.join("");
  };

  /** Compose the full card content while progress is engaged: the step panel
   *  before any text exists, streamed text with a running-step footer after. */
  const composeProgressContent = (now: number): string => {
    const base = buildCombinedStreamText(reasoningText, streamText);
    if (!base) {
      return progressTracker?.renderPanel(now) ?? "";
    }
    const footer = progressTracker?.renderFooter(now) ?? "";
    return footer ? `${base}\n\n${footer}` : base;
  };

  const flushStreamingCardUpdate = () => {
    partialUpdateQueue = partialUpdateQueue.then(async () => {
      if (guard.shouldSkip("flushUpdate")) {
        return;
      }
      if (streamingStartPromise) {
        await streamingStartPromise;
      }
      if (!streaming?.isActive()) {
        return;
      }
      if (progressActive) {
        // Progress content is a composed full snapshot; never merge with deltas.
        await streaming.render(composeProgressContent(Date.now()));
      } else {
        await streaming.update(buildCombinedStreamText(reasoningText, streamText));
      }
    });
  };

  const queueStreamingUpdate = (
    nextText: string,
    options?: {
      dedupeWithLastPartial?: boolean;
      mode?: StreamTextUpdateMode;
    },
  ) => {
    if (!nextText) {
      return;
    }
    if (options?.dedupeWithLastPartial && nextText === lastPartial) {
      return;
    }
    if (options?.dedupeWithLastPartial) {
      lastPartial = nextText;
    }
    const mode = options?.mode ?? "snapshot";
    streamText =
      mode === "delta" ? `${streamText}${nextText}` : mergeStreamingText(streamText, nextText);
    flushStreamingCardUpdate();
  };

  const queueReasoningUpdate = (nextThinking: string) => {
    if (!nextThinking) {
      return;
    }
    reasoningText = nextThinking;
    flushStreamingCardUpdate();
  };

  const startStreaming = () => {
    if (guard.shouldSkip("startStreaming")) {
      return;
    }
    if (!streamingEnabled || streamingStartPromise || streaming) {
      return;
    }
    streamingStartPromise = (async () => {
      const creds =
        account.appId && account.appSecret
          ? { appId: account.appId, appSecret: account.appSecret, domain: account.domain }
          : null;
      if (!creds) {
        return;
      }

      streaming = new FeishuStreamingSession(createFeishuClient(account), creds, (message) =>
        params.runtime.log?.(`feishu[${account.accountId}] ${message}`),
      );
      try {
        const cardHeader = resolveCardHeader(agentId, identity);
        const cardNote = resolveCardNote(agentId, identity, prefixContext.prefixContext);
        await streaming.start(chatId, resolveReceiveIdType(chatId), {
          replyToMessageId,
          replyInThread: effectiveReplyInThread,
          rootId,
          header: cardHeader,
          note: cardNote,
          // When progress engaged before any text, show the panel immediately
          // instead of the "Thinking..." placeholder.
          initialContent:
            progressActive && !streamText && !reasoningText
              ? progressTracker?.renderPanel(Date.now())
              : undefined,
        });
      } catch (error) {
        params.runtime.error?.(`feishu: streaming start failed: ${String(error)}`);
        streaming = null;
        streamingStartPromise = null; // allow retry on next deliver
      }
    })();
  };

  const stopProgressTicker = () => {
    if (progressTicker) {
      clearInterval(progressTicker);
      progressTicker = null;
    }
  };

  const startProgressTicker = () => {
    if (progressTicker) {
      return;
    }
    // Slow lane: keep the elapsed time ticking during long single-tool runs
    // (the case where the typing-reaction TTL of 2 min runs out).
    progressTicker = setInterval(() => {
      if (!streaming?.isActive()) {
        stopProgressTicker();
        return;
      }
      flushStreamingCardUpdate();
    }, PROGRESS_TICK_INTERVAL_MS);
  };

  const handleProgressItem = async (item: ProgressItemEvent) => {
    if (!progressTracker || guard.shouldSkip("progressItem")) {
      return;
    }
    const now = Date.now();
    progressTracker.recordItem(item, now);
    if (!progressTracker.isEngaged() && progressTracker.shouldEngage(now)) {
      progressTracker.markEngaged();
      progressActive = true;
      startStreaming();
      startProgressTicker();
      // Hand off: the live progress card supersedes the typing reaction. Best
      // effort: the core fires this item callback without awaiting it, so a
      // rate-limit error would otherwise end up as an unhandled rejection. The
      // reaction state is kept so the regular typing stop retries the removal.
      await removeTypingReaction().catch((error) =>
        logTypingFailure({
          log: (message) => params.runtime.log?.(message),
          channel: "feishu",
          action: "stop",
          error,
        }),
      );
    }
    if (progressActive && progressTracker.shouldRender(now)) {
      progressTracker.markRendered(now);
      flushStreamingCardUpdate();
    }
  };

  /** Finalize the streaming card. Resolves to the error that stopped the final
   *  content write, or null once the card reached its final state. It never
   *  rejects: the core dispatcher invokes onIdle/onError without awaiting them,
   *  so a rejection from here would be unhandled and terminate the gateway. */
  const closeStreaming = async (
    emptyTextFallback?: string,
    options?: { reportFailure?: boolean },
  ): Promise<unknown> => {
    if (guard.shouldSkip("closeStreaming")) {
      return null;
    }
    if (streamingStartPromise) {
      await streamingStartPromise;
    }
    await partialUpdateQueue;
    let closeError: unknown = null;
    let closedAnswerText = "";
    if (streaming?.isActive()) {
      let text = buildCombinedStreamText(reasoningText, streamText);
      // Progress card with no streamed text (silent reply / media-only):
      // replace the stale "running" panel with a terminal line instead of
      // leaving it frozen.
      if (!text && progressActive) {
        text = emptyTextFallback ?? "✅ Done";
      }
      text = sanitizeTextForCard(text);
      if (mentionTargets?.length) {
        text = buildMentionedCardContent(mentionTargets, text);
      }
      const finalNote = resolveCardNote(agentId, identity, prefixContext.prefixContext);
      try {
        await streaming.close(text, { note: finalNote, replaceFinal: progressActive || undefined });
        // The card reached its final state with this answer on screen.
        closedAnswerText = streamText;
      } catch (error) {
        closeError = error;
        if (options?.reportFailure !== false) {
          params.runtime.error?.(
            `feishu[${account.accountId}] streaming card close failed: ${String(error)}`,
          );
        }
      }
    }
    if (closedAnswerText) {
      shownCardText = shownCardText ? `${shownCardText}\n${closedAnswerText}` : closedAnswerText;
    }
    stopProgressTicker();
    streaming = null;
    streamingStartPromise = null;
    streamText = "";
    lastPartial = "";
    reasoningText = "";
    return closeError;
  };

  const sendChunkedTextReply = async (params: {
    text: string;
    useCard: boolean;
    infoKind?: string;
    sendChunk: (params: { chunk: string; isFirst: boolean }) => Promise<void>;
  }) => {
    const chunkSource = params.useCard
      ? params.text
      : core.channel.text.convertMarkdownTables(params.text, tableMode);
    const chunks = resolveTextChunksWithFallback(
      chunkSource,
      core.channel.text.chunkTextWithMode(chunkSource, textChunkLimit, chunkMode),
    );
    for (const [index, chunk] of chunks.entries()) {
      await params.sendChunk({
        chunk,
        isFirst: index === 0,
      });
    }
    if (params.infoKind === "final") {
      deliveredFinalTexts.add(params.text);
    }
  };

  const sendMediaReplies = async (payload: ReplyPayload) => {
    await sendMediaWithLeadingCaption({
      mediaUrls: resolveSendableOutboundReplyParts(payload).mediaUrls,
      caption: "",
      send: async ({ mediaUrl }) => {
        await sendMediaFeishu({
          cfg,
          to: chatId,
          mediaUrl,
          replyToMessageId: sendReplyToMessageId,
          replyInThread: effectiveReplyInThread,
          accountId,
        });
      },
    });
  };

  /** One line per outbound reply delivery, so a message that shows up twice can be
   *  traced to the route that produced each copy. `fp` identifies the content. */
  const logDeliveryReply = (
    kind: string,
    route:
      | "card-stream"
      | "card"
      | "structured-card"
      | "text"
      | "media"
      | "skipped-duplicate-final"
      | "skipped-shown-in-card",
    text: string,
  ) => {
    params.runtime.log?.(
      `feishu[${account.accountId}] reply deliver kind=${kind} route=${route} len=${text.length} fp=${fingerprintReplyText(text)}`,
    );
  };

  const { dispatcher, replyOptions, markDispatchIdle } =
    core.channel.reply.createReplyDispatcherWithTyping({
      responsePrefix: prefixContext.responsePrefix,
      responsePrefixContextProvider: prefixContext.responsePrefixContextProvider,
      humanDelay: core.channel.reply.resolveHumanDelayConfig(cfg, agentId),
      onReplyStart: async () => {
        deliveredFinalTexts.clear();
        shownCardText = "";
        // Anchor the progress threshold clock at run start.
        progressTracker?.setAnchor(Date.now());
        if (streamingEnabled && renderMode === "card") {
          startStreaming();
        }
        await typingCallbacks?.onReplyStart?.();
      },
      deliver: async (payload: ReplyPayload, info) => {
        const reply = resolveSendableOutboundReplyParts(payload);
        const text = reply.text;
        const hasText = reply.hasText;
        const hasMedia = reply.hasMedia;
        const skipTextForDuplicateFinal =
          info?.kind === "final" && hasText && deliveredFinalTexts.has(text);
        // A streaming card shows every assistant message of the run while it streams,
        // so a later final payload whose text the card already displayed must not open
        // a second card: the reader would see the same answer twice.
        const skipTextShownInCard =
          info?.kind === "final" &&
          hasText &&
          !streaming?.isActive() &&
          isTextShownInCard(text, shownCardText);
        const shouldDeliverText = hasText && !skipTextForDuplicateFinal && !skipTextShownInCard;
        const kind = info?.kind ?? "final";

        if (!shouldDeliverText && !hasMedia) {
          if (skipTextForDuplicateFinal) {
            logDeliveryReply(kind, "skipped-duplicate-final", text);
          } else if (skipTextShownInCard) {
            logDeliveryReply(kind, "skipped-shown-in-card", text);
          }
          return;
        }

        if (shouldDeliverText) {
          const useCard = renderMode === "card" || (renderMode === "auto" && shouldUseCard(text));
          const hadActiveCard = streaming?.isActive() === true;

          if (info?.kind === "block") {
            // Drop internal block chunks unless we can safely consume them as
            // streaming-card fallback content.
            if (!(streamingEnabled && useCard)) {
              return;
            }
            startStreaming();
            if (streamingStartPromise) {
              await streamingStartPromise;
            }
          }

          if (info?.kind === "final" && streamingEnabled && useCard) {
            startStreaming();
            if (streamingStartPromise) {
              await streamingStartPromise;
            }
          }

          if (streaming?.isActive()) {
            if (info?.kind === "block") {
              // Some runtimes emit block payloads without onPartial/final callbacks.
              // Mirror block text into streamText so onIdle close still sends content.
              queueStreamingUpdate(text, { mode: "delta" });
            }
            if (info?.kind === "final") {
              streamText = mergeStreamingText(streamText, text);
              logDeliveryReply(kind, hadActiveCard ? "card-stream" : "card", text);
              const closeError = await closeStreaming(undefined, { reportFailure: false });
              if (closeError !== null) {
                // The card never received the final text. Reject so the core
                // dispatcher counts the reply as failed and this text is not
                // recorded as delivered.
                throw new Error(`streaming card final update failed: ${String(closeError)}`);
              }
              deliveredFinalTexts.add(text);
            }
            // Send media even when streaming handled the text
            if (hasMedia) {
              await sendMediaReplies(payload);
              logDeliveryReply(kind, "media", reply.mediaUrls.join(","));
            }
            return;
          }

          if (useCard) {
            const cardHeader = resolveCardHeader(agentId, identity);
            const cardNote = resolveCardNote(agentId, identity, prefixContext.prefixContext);
            await sendChunkedTextReply({
              text: sanitizeTextForCard(text),
              useCard: true,
              infoKind: info?.kind,
              sendChunk: async ({ chunk, isFirst }) => {
                await sendStructuredCardFeishu({
                  cfg,
                  to: chatId,
                  text: chunk,
                  replyToMessageId: sendReplyToMessageId,
                  replyInThread: effectiveReplyInThread,
                  mentions: isFirst ? mentionTargets : undefined,
                  accountId,
                  header: cardHeader,
                  note: cardNote,
                });
              },
            });
            logDeliveryReply(kind, "structured-card", text);
          } else {
            await sendChunkedTextReply({
              text,
              useCard: false,
              infoKind: info?.kind,
              sendChunk: async ({ chunk, isFirst }) => {
                await sendMessageFeishu({
                  cfg,
                  to: chatId,
                  text: chunk,
                  replyToMessageId: sendReplyToMessageId,
                  replyInThread: effectiveReplyInThread,
                  mentions: isFirst ? mentionTargets : undefined,
                  accountId,
                });
              },
            });
            logDeliveryReply(kind, "text", text);
          }
        }

        if (hasMedia) {
          await sendMediaReplies(payload);
          logDeliveryReply(kind, "media", reply.mediaUrls.join(","));
        }
      },
      onError: async (error, info) => {
        params.runtime.error?.(
          `feishu[${account.accountId}] ${info.kind} reply failed: ${String(error)}`,
        );
        guard.terminate("onError", error);
        await closeStreaming("⚠️ Failed");
        typingCallbacks?.onIdle?.();
      },
      onIdle: async () => {
        await closeStreaming("✅ Done");
        typingCallbacks?.onIdle?.();
      },
      onCleanup: () => {
        typingCallbacks?.onCleanup?.();
      },
    });

  return {
    dispatcher,
    replyOptions: {
      ...replyOptions,
      onModelSelected: prefixContext.onModelSelected,
      onRunMeta: prefixContext.onRunMeta,
      disableBlockStreaming: true,
      onItemEvent: progressEnabled
        ? (item: ProgressItemEvent) => handleProgressItem(item)
        : undefined,
      onPartialReply: streamingEnabled
        ? (payload: ReplyPayload) => {
            if (!payload.text) {
              return;
            }
            queueStreamingUpdate(payload.text, {
              dedupeWithLastPartial: true,
              mode: "snapshot",
            });
          }
        : undefined,
      onReasoningStream: reasoningPreviewEnabled
        ? (payload: ReplyPayload) => {
            if (!payload.text) {
              return;
            }
            startStreaming();
            queueReasoningUpdate(payload.text);
          }
        : undefined,
      onReasoningEnd: reasoningPreviewEnabled ? () => {} : undefined,
    },
    markDispatchIdle,
  };
}

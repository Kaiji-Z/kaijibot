import { MoreHorizontal, X } from "lucide-react";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CONNECTION_LOST_EVENT } from "../../app/gateway-connection.ts";
import { useHostDismiss } from "../../app/host-back.ts";
import { navigate } from "../../app/router.ts";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { MarkdownView } from "../../components/MarkdownView.tsx";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import { applyChatDelta, createStreamRepairer } from "../../domain/stream-delta.ts";
import {
  mergeRoomHistories,
  relayFromAgentEvent,
  roomTimelineOf,
  textOfContent,
  viewRoomWhileStreaming,
  type RoomMessageEntry,
  type RoomRelayEntry,
  type RoomSource,
  type RoomStream,
} from "../../domain/timeline.ts";
import type { Room } from "../../domain/types.ts";
import { gatewayEventBus } from "../../gateway/event-bus.ts";
import { useI18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/agents.ts";
import { fetchChatHistory, fetchChatSnapshot } from "../../rpc/chat.ts";
import type { ChatMessageRow } from "../../rpc/chat.ts";
import { sendRoomMessage } from "../../rpc/coordination.ts";
import { subscribeSessionMessages, unsubscribeSessionMessages } from "../../rpc/sessions.ts";
import { useStores } from "../../state/stores-context.tsx";
import { RunActivity } from "../bot/run/RunActivity.tsx";
import { CopyButton } from "../bot/timeline/CopyButton.tsx";
import { SpeakButton } from "../bot/timeline/SpeakButton.tsx";
import { roomFeatures } from "./room-features.ts";
import { DissolveSheet, MembersDrawer, RenameSheet } from "./RoomDrawers.tsx";

// One room (spec §5.7): the header (back, name, member avatars, the 默认发给 badge, the
// ⋯ menu), the merged timeline over every member's room session (§7.5: dedup of the user's
// broadcast, the A → B relay rows) and the composer with @-member chips. The member sessions
// are read with one chat.history each + sessions.messages.subscribe; the runs of those
// sessions are already folded in the bots store.
//
// A member's reply streams into the room as it is written (2026-12-27), under the member's
// name, after its run's block; several members can write at once.

/** How far from the bottom still counts as at the bottom, while a reply streams. */
const FOLLOW_GAP_PX = 80;

export function RoomPage({ roomId }: { roomId: string }) {
  const { t } = useI18n();
  const stores = useStores();
  const connection = useGatewayConnection();
  // The page's one way back is the top bar's (AppShell): it returns to the room list, or to the
  // screen the room opened from. The header's own arrow — a bare one, only on the phone and the
  // narrow layout — went (2026-12-27).
  const connected = connection.status === "connected";
  const bots = stores.bots();
  const room = stores.coordination((state) => state.rooms.find((entry) => entry.id === roomId));

  const nameOf = useMemo(() => {
    const map = new Map(bots.bots.map((bot) => [bot.id, bot.name || bot.id]));
    return (id: string) => map.get(id) ?? id;
  }, [bots.bots]);

  const { rowsBySession, finals, relays, streams } = useRoomTimeline(
    room,
    connection.request,
    connected,
  );

  const sources: RoomSource[] = useMemo(
    () =>
      room
        ? Object.entries(room.sessionKeys).map(([botId, sessionKey]) => ({
            botId,
            sessionKey,
            rows: rowsBySession[sessionKey] ?? [],
          }))
        : [],
    [room, rowsBySession],
  );
  const roomSessionKeys = useMemo(
    () => (room ? new Set(Object.values(room.sessionKeys)) : new Set<string>()),
    [room],
  );
  const roomRuns = useMemo(
    () => Object.values(bots.runs).filter((run) => roomSessionKeys.has(run.sessionKey)),
    [bots.runs, roomSessionKeys],
  );
  const entries = useMemo(
    () =>
      roomTimelineOf({
        messages: mergeRoomHistories(sources),
        runs: roomRuns,
        finals,
        relays,
      }),
    [sources, roomRuns, finals, relays],
  );

  // The replies on their way, keyed by run. A run that is over has no stream left: its last
  // frame may have been lost (the stream ends on the run's final, abort or failure frame, and
  // on a lost connection — a run the page sees end is over whatever came).
  const liveStreams = useMemo(() => {
    if (!roomFeatures.stream) {
      return {};
    }
    const kept: Record<string, RoomStream> = {};
    for (const [runId, stream] of Object.entries(streams)) {
      const state = bots.runs[runId]?.state;
      if (state === undefined || state === "running") {
        kept[runId] = stream;
      }
    }
    return kept;
  }, [streams, bots.runs]);
  const view = useMemo(() => viewRoomWhileStreaming(entries, liveStreams), [entries, liveStreams]);
  // What the follow below keys on: the live bubbles' words, in their order.
  const streamTick = useMemo(
    () =>
      view.waiting.map((runId) => liveStreams[runId]?.text ?? "").join("\u0000") +
      Object.values(view.live).join("\u0000"),
    [view, liveStreams],
  );

  // Follow the bottom while a reply streams; a reader who scrolled away keeps their place until
  // they come back to the bottom. The gap is measured after every render and on every scroll,
  // so the step before this one is what decides it — a reply's first words do not yank a reader
  // who is up in the history.
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const gapRef = useRef(0);
  const measure = () => {
    const element = timelineRef.current;
    if (element) {
      gapRef.current = element.scrollHeight - element.scrollTop - element.clientHeight;
    }
  };
  useLayoutEffect(() => {
    const element = timelineRef.current;
    if (element && streamTick !== "" && gapRef.current <= FOLLOW_GAP_PX) {
      element.scrollTop = element.scrollHeight;
    }
  }, [streamTick]);
  useLayoutEffect(measure);

  // Header menu + the three sheets it opens.
  const [menuOpen, setMenuOpen] = useState(false);
  // Open, the header's menu is what the host's back key closes first (host-back.ts).
  useHostDismiss(menuOpen, () => setMenuOpen(false));
  const [renaming, setRenaming] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [dissolving, setDissolving] = useState(false);

  if (!room) {
    return (
      <section className="page page-room" data-route="room">
        <header className="room-header">
          <span className="room-header__name">{roomId}</span>
        </header>
        <p className="page-rooms__empty">{t("room.missing")}</p>
      </section>
    );
  }

  return (
    <section className="page page-room" data-route="room">
      <header className="room-header">
        <span className="room-header__name">{room.name}</span>
        <span className="room-header__avatars" aria-hidden>
          {room.memberAgentIds.map((id) => (
            <span key={id} className="room-card__avatar">
              {(nameOf(id) || id).slice(0, 1).toUpperCase()}
            </span>
          ))}
        </span>
        <span className="room-header__default">
          {t("room.defaultBadge", { name: nameOf(room.defaultAgentId) })}
        </span>
        <span className="room-header__menu-wrap">
          <button
            type="button"
            className="room-header__menu"
            aria-label={t("room.menu")}
            aria-expanded={menuOpen}
            data-testid="room-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <MoreHorizontal size={20} aria-hidden />
          </button>
          {menuOpen ? (
            <span className="bubble__menu room-header__menu-list" role="menu">
              <button
                type="button"
                role="menuitem"
                data-testid="room-menu-rename"
                onClick={() => {
                  setMenuOpen(false);
                  setRenaming(true);
                }}
              >
                {t("room.rename")}
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="room-menu-members"
                onClick={() => {
                  setMenuOpen(false);
                  setMembersOpen(true);
                }}
              >
                {t("room.members")}
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="room-menu-dissolve"
                onClick={() => {
                  setMenuOpen(false);
                  setDissolving(true);
                }}
              >
                {t("room.dissolve")}
              </button>
            </span>
          ) : null}
        </span>
      </header>
      <div
        ref={timelineRef}
        className="room-timeline"
        data-testid="room-timeline"
        onScroll={measure}
      >
        {entries.length === 0 && view.waiting.length === 0 ? (
          <p className="timeline__empty">{t("room.emptyTimeline")}</p>
        ) : null}
        {view.entries.map((entry, index) => {
          if (entry.kind === "message") {
            return <RoomBubble key={keyOf(entry, index)} entry={entry} nameOf={nameOf} />;
          }
          if (entry.kind === "relay") {
            return (
              <p
                key={`relay-${entry.fromBotId}-${entry.toBotId}-${entry.at}-${index}`}
                className="room-relay"
                data-testid="room-relay"
              >
                {t("room.relayLine", {
                  from: nameOf(entry.fromBotId),
                  to: nameOf(entry.toBotId),
                })}
              </p>
            );
          }
          // A room's timeline shows several bots: each block of work names the one doing it.
          const liveText = view.live[entry.runId];
          return (
            <Fragment key={entry.runId}>
              <RunActivity
                entry={entry}
                retry={null}
                onRetry={undefined}
                speaker={entry.run.botId ? nameOf(entry.run.botId) : undefined}
                streaming={liveText !== undefined}
              />
              {liveText !== undefined ? (
                <RoomLiveBubble name={speakerOf(entry.run.sessionKey, nameOf)} text={liveText} />
              ) : null}
            </Fragment>
          );
        })}
        {/* A run whose block is not on the page yet (its first words came before the store
            heard of the run): its words stand at the end until the block lands under them. */}
        {view.waiting.map((runId) => (
          <RoomLiveBubble
            key={`${runId}-live`}
            name={speakerOf(liveStreams[runId]?.sessionKey ?? "", nameOf)}
            text={liveStreams[runId]?.text ?? ""}
          />
        ))}
      </div>
      <RoomComposer room={room} nameOf={nameOf} request={connection.request} />
      <RenameSheet
        open={renaming}
        onOpenChange={setRenaming}
        room={room}
        request={connection.request}
      />
      <MembersDrawer
        open={membersOpen}
        onOpenChange={setMembersOpen}
        room={room}
        nameOf={nameOf}
        request={connection.request}
        runs={roomRuns}
      />
      <DissolveSheet
        open={dissolving}
        onOpenChange={setDissolving}
        room={room}
        request={connection.request}
        onDissolved={() => navigate("room")}
      />
    </section>
  );
}

function keyOf(entry: RoomMessageEntry, index: number): string {
  return entry.messageId ?? `${entry.botId ?? "u"}-${entry.at}-${index}`;
}

/** The member a room session belongs to, by name. */
function speakerOf(sessionKey: string, nameOf: (id: string) => string): string {
  const botId = botIdOfSessionKey(sessionKey);
  return botId ? nameOf(botId) || "?" : "?";
}

/** Who said it: the avatar and the name over a room bubble (the mock in §5.7); what comes
 *  after the name (the 发给 … chip) is the caller's. */
function RoomWho({
  label,
  capitalize,
  children,
}: {
  label: string;
  capitalize: boolean;
  children?: ReactNode;
}) {
  const shown = capitalize ? label.slice(0, 1).toUpperCase() : label.slice(0, 1);
  return (
    <span className="room-bubble__who">
      <span aria-hidden className="room-card__avatar">
        {shown}
      </span>
      <span className="room-bubble__name">{label}</span>
      {children}
    </span>
  );
}

/** One merged message: avatar, name, and the 发给 … annotation on a deduped broadcast (§7.5).
 * The user's own words show as 你 (the mock in §5.7), with every bot they went to named. */
function RoomBubble({
  entry,
  nameOf,
}: {
  entry: RoomMessageEntry;
  nameOf: (id: string) => string;
}) {
  const { t } = useI18n();
  const mine = entry.role === "user";
  // What a reply offers once it is on the page (the bot page's rule): read it aloud, copy it.
  const canSpeak = !mine && !entry.failed && Boolean(entry.text);
  return (
    <div
      className={`bubble ${mine ? "bubble--user" : "bubble--assistant"} room-bubble`}
      data-testid={mine ? "room-user-bubble" : "room-bot-bubble"}
      data-bot={mine ? undefined : (entry.botId ?? undefined)}
    >
      <RoomWho label={mine ? t("room.you") : nameOf(entry.botId ?? "") || "?"} capitalize={!mine}>
        {mine && entry.sentTo.length > 1 ? (
          <span className="room-bubble__sent-to" data-testid="room-sent-to">
            {t("room.sentTo", { names: entry.sentTo.map(nameOf).join("、") })}
          </span>
        ) : null}
      </RoomWho>
      {/* A reply is typeset like every other surface (the bot page uses the same renderer):
          block by block, what it offers under it. It used to be one sanitized string here. */}
      <MarkdownView text={entry.text} />
      {canSpeak ? (
        <div className="bubble__footer">
          <CopyButton text={entry.text} />
          <SpeakButton text={entry.text} />
        </div>
      ) : null}
    </div>
  );
}

/** A member's reply on its way: the stream under the member's name, the caret on its last word. */
function RoomLiveBubble({ name, text }: { name: string; text: string }) {
  return (
    <div
      className="bubble bubble--assistant bubble--streaming room-bubble"
      data-testid="room-streaming-bubble"
    >
      <RoomWho label={name} capitalize />
      <MarkdownView text={text} live />
    </div>
  );
}

// ── The composer: @ member chips → rooms.send (§5.7: no chips → the room's default bot) ──

function RoomComposer({
  room,
  nameOf,
  request,
}: {
  room: Room;
  nameOf: (id: string) => string;
  request: GatewayRequest;
}) {
  const { t } = useI18n();
  const [text, setText] = useState("");
  const [chips, setChips] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The trailing @token opens the picker (the bot composer's rule, narrowed to room members).
  const mentionQuery = /(?:^|\s)@([^@\s]*)$/.exec(text)?.[1] ?? null;
  const matches = useMemo(() => {
    if (mentionQuery === null) {
      return [];
    }
    const query = mentionQuery.toLowerCase();
    return room.memberAgentIds
      .filter((id) => !chips.includes(id))
      .filter((id) => id.toLowerCase().includes(query) || nameOf(id).toLowerCase().includes(query));
  }, [mentionQuery, room.memberAgentIds, chips, nameOf]);

  const pickMember = (id: string) => {
    setChips((current) => [...current, id]);
    setText((current) => current.replace(/(?:^|\s)@[^@\s]*$/, ""));
  };

  const send = async () => {
    const raw = text.trim();
    if (!raw || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // §7.5: chips name the targets; an empty array routes to the room's default bot.
      await sendRoomMessage(request, { roomId: room.id, message: raw, toAgentIds: chips });
      setText("");
      setChips([]);
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="room-composer" data-testid="room-composer">
      {mentionQuery !== null ? (
        <div className="composer__panel" role="listbox" aria-label={t("room.pickerLabel")}>
          {matches.map((id) => (
            <div
              key={id}
              role="option"
              aria-selected={false}
              tabIndex={0}
              className="composer__command"
              data-testid={`room-mention-${id}`}
              onClick={() => pickMember(id)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  pickMember(id);
                }
              }}
            >
              <span className="composer__command-name">{nameOf(id)}</span>
            </div>
          ))}
          {matches.length === 0 ? (
            <div className="composer__command" data-testid="room-mention-empty">
              {t("room.pickerEmpty")}
            </div>
          ) : null}
        </div>
      ) : null}
      {chips.length > 0 ? (
        <div className="room-composer__chips" data-testid="room-chips">
          {chips.map((id) => (
            <span key={id} className="composer__mention-chip">
              <span>@{nameOf(id)}</span>
              <button
                type="button"
                aria-label={t("room.chipRemove", { name: nameOf(id) })}
                onClick={() => setChips((current) => current.filter((entry) => entry !== id))}
              >
                <X aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <p className="room-composer__hint" data-testid="room-hint">
          {t("room.sendToHint", { name: nameOf(room.defaultAgentId) })}
        </p>
      )}
      <form
        className="composer__input-row"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          className="composer__input"
          placeholder={t("room.placeholder")}
          value={text}
          onChange={(event) => setText(event.target.value)}
          data-testid="room-input"
        />
        <button
          type="submit"
          className="btn btn--primary"
          disabled={busy || !text.trim()}
          data-testid="room-send"
        >
          {t("action.send")}
        </button>
      </form>
      {error ? (
        <p className="composer__error" role="alert" data-testid="room-error">
          {t("room.sendFailed", { error })}
        </p>
      ) : null}
    </div>
  );
}

// ── The data hook: one chat.history per member session + live mirrors + relay recognition ──

function useRoomTimeline(
  room: Room | undefined,
  request: GatewayRequest,
  connected: boolean,
): {
  rowsBySession: Record<string, ChatMessageRow[]>;
  finals: Record<string, { text: string }>;
  relays: RoomRelayEntry[];
  /** Keyed by runId: a member's reply on its way — its streamed text and the session it is written in. */
  streams: Record<string, RoomStream>;
} {
  const [rowsBySession, setRowsBySession] = useState<Record<string, ChatMessageRow[]>>({});
  const [finals, setFinals] = useState<Record<string, { text: string }>>({});
  const [relays, setRelays] = useState<RoomRelayEntry[]>([]);
  const relaysRef = useRef<RoomRelayEntry[]>([]);
  relaysRef.current = relays;
  // The replies on their way (§5.11 performance rule): the deltas land in this buffer and
  // flush once per animation frame; the stores never see them. Several members can write at
  // once, so they are keyed by run, in the order they came (a Map keeps it).
  const [streams, setStreams] = useState<Record<string, RoomStream>>({});
  const streamBuffer = useRef(new Map<string, RoomStream>());
  const streamFrame = useRef<number | null>(null);

  // The key set is cached by its hash: every coordination.changed replaces the rooms array
  // with new objects, and without this both effects below would tear down and re-pull on an
  // unrelated room changing elsewhere (review finding).
  const keysCacheRef = useRef<{ hash: string; keys: string[] }>({ hash: "", keys: [] });
  const sessionKeys = useMemo(() => {
    const keys = room ? Object.values(room.sessionKeys) : [];
    const hash = keys.join("|");
    if (keysCacheRef.current.hash === hash) {
      return keysCacheRef.current.keys;
    }
    keysCacheRef.current = { hash, keys };
    return keys;
  }, [room]);
  const keysHash = sessionKeys.join("|");

  useEffect(() => {
    setRowsBySession({});
    setFinals({});
    setRelays([]);
    if (!connected || sessionKeys.length === 0) {
      return;
    }
    let cancelled = false;
    const pull = async () => {
      // One history per member session, in parallel (§7.5).
      const settled = await Promise.all(
        sessionKeys.map(async (sessionKey) => {
          try {
            return [
              sessionKey,
              await fetchChatHistory(request, { sessionKey, limit: 100, maxChars: 20_000 }),
            ] as const;
          } catch {
            return [sessionKey, [] as ChatMessageRow[]] as const;
          }
        }),
      );
      if (!cancelled) {
        setRowsBySession(Object.fromEntries(settled));
      }
    };
    void pull();
    void subscribeSessionMessages(request, { sessionKeys }).catch(() => {});
    return () => {
      cancelled = true;
      // The gateway keeps per-connection subscriptions until told otherwise; without this,
      // every visited room stays subscribed for the whole connection (review finding).
      void unsubscribeSessionMessages(request, { sessionKeys }).catch(() => {});
    };
  }, [keysHash, connected, request, sessionKeys]);

  // Live mirrors: session.message merges rows; chat delta is a reply on its way and chat
  // final records the turn's text; the agent tool start with name === "sessions_send" becomes a
  // relay row (§7.5).
  useEffect(() => {
    streamBuffer.current = new Map();
    setStreams({});
    const flushStreams = () => {
      streamFrame.current = null;
      setStreams(Object.fromEntries(streamBuffer.current));
    };
    const scheduleStreams = () => {
      if (streamFrame.current === null) {
        streamFrame.current = requestAnimationFrame(flushStreams);
      }
    };
    const offMessage = gatewayEventBus.on("session.message", (payload) => {
      const data = (payload ?? {}) as {
        sessionKey?: string;
        message?: { role?: string };
      };
      if (!data.sessionKey || !sessionKeys.includes(data.sessionKey)) {
        return;
      }
      const message = data.message as ChatMessageRow | undefined;
      if (!message || (message.role !== "user" && message.role !== "assistant")) {
        return;
      }
      const row: ChatMessageRow = { ...message };
      setRowsBySession((current) => ({
        ...current,
        [data.sessionKey as string]: mergeMessageRowByKey(
          current[data.sessionKey as string] ?? [],
          row,
        ),
      }));
    });
    // A frame of a reply's stream was dropped (the gateway skips a slow socket's frames): the
    // words come from the gateway, and the stream goes on from them (domain/stream-delta.ts).
    const repairer = createStreamRepairer<{ runId: string; sessionKey: string }>({
      // The key is an object built per frame: what makes two of them the same stream is the run
      // and the session, or every frame behind a hole asks again.
      keyOf: (target) => `${target.sessionKey}\u0000${target.runId}`,
      ask: async (target) => {
        const snapshot = await fetchChatSnapshot(request, target);
        return snapshot.runId ? snapshot.text : null;
      },
      onText: (target, text) => {
        if (!streamBuffer.current.has(target.runId)) {
          return;
        }
        streamBuffer.current.set(target.runId, { sessionKey: target.sessionKey, text });
        scheduleStreams();
      },
    });
    const offChat = gatewayEventBus.on("chat", (payload) => {
      const data = (payload ?? {}) as {
        sessionKey?: string;
        state?: string;
        runId?: string;
        delta?: { from: number; text: string };
        message?: { content?: unknown; timestamp?: number };
      };
      const sessionKey = data.sessionKey;
      if (!sessionKey || !sessionKeys.includes(sessionKey)) {
        return;
      }
      if (data.state === "delta") {
        if (roomFeatures.stream && data.runId) {
          // The frame's words at their offset (domain/stream-delta.ts); a frame ahead of what
          // is shown is a dropped one, and the gateway hands over the words so far.
          const shown = streamBuffer.current.get(data.runId)?.text ?? "";
          const applied = applyChatDelta(shown, data);
          if (applied.gap) {
            void repairer.repair({ runId: data.runId, sessionKey });
          } else if (applied.text !== shown) {
            streamBuffer.current.set(data.runId, { sessionKey, text: applied.text });
            scheduleStreams();
          }
        }
        return;
      }
      // final / error / aborted end the stream of the run they name (every stream of the
      // session when the frame names none).
      const before = streamBuffer.current.size;
      if (data.runId) {
        streamBuffer.current.delete(data.runId);
      } else {
        for (const [runId, stream] of streamBuffer.current) {
          if (stream.sessionKey === sessionKey) {
            streamBuffer.current.delete(runId);
          }
        }
      }
      if (streamBuffer.current.size !== before) {
        scheduleStreams();
      }
      if (data.state !== "final") {
        return;
      }
      const text = textOfContent(data.message?.content);
      if (!text || !data.runId) {
        return;
      }
      // Keyed by run: the block of one run carries that run's final only (never the room's
      // latest reply on every block), and only until the member's persisted row renders.
      setFinals((current) => ({
        ...current,
        [data.runId as string]: { text },
      }));
    });
    const offAgent = gatewayEventBus.on("agent", (payload) => {
      const relay = relayFromAgentEvent(payload as never);
      if (!relay) {
        return;
      }
      const key = `${relay.fromBotId}>${relay.toBotId}@${relay.at}`;
      const existing = relaysRef.current;
      if (existing.some((entry) => `${entry.fromBotId}>${entry.toBotId}@${entry.at}` === key)) {
        return;
      }
      setRelays([...existing, relay]);
    });
    // The socket that carried the streams is gone: no last frame of them will come. Each reply
    // stands as what the gateway saved of it, and a frame of the same run after the reconnect
    // opens its bubble again — a delta of a `chat-deltas` connection names an offset the page
    // is behind, and the gateway's words come in place of it — the bot page's rule, where a
    // half-written reply once stayed for good (2026-12-27).
    const offLost = gatewayEventBus.on(CONNECTION_LOST_EVENT, () => {
      repairer.reset();
      streamBuffer.current.clear();
      scheduleStreams();
    });
    return () => {
      offMessage();
      offChat();
      offAgent();
      offLost();
      repairer.reset();
      if (streamFrame.current !== null) {
        cancelAnimationFrame(streamFrame.current);
        streamFrame.current = null;
      }
    };
  }, [sessionKeys]);

  return { rowsBySession, finals, relays, streams };
}

// `session.message` mirrors can repeat a row under the same id — merge by id like the chat store.
function mergeMessageRowByKey(rows: ChatMessageRow[], row: ChatMessageRow): ChatMessageRow[] {
  const key = row.messageId ?? `t:${row.role ?? ""}:${row.timestamp ?? 0}`;
  const index = rows.findIndex(
    (existing) =>
      (existing.messageId ?? `t:${existing.role ?? ""}:${existing.timestamp ?? 0}`) === key,
  );
  if (index >= 0) {
    const next = [...rows];
    next[index] = row;
    return next;
  }
  return [...rows, row];
}

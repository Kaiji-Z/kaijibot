import { ChevronLeft, MoreHorizontal, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { navigate } from "../../app/router.ts";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useLayout } from "../../app/useLayout.ts";
import {
  mergeRoomHistories,
  relayFromAgentEvent,
  roomTimelineOf,
  textOfContent,
  type RoomMessageEntry,
  type RoomRelayEntry,
  type RoomSource,
} from "../../domain/timeline.ts";
import type { Room } from "../../domain/types.ts";
import { gatewayEventBus } from "../../gateway/event-bus.ts";
import { toSanitizedMarkdownHtml } from "../../gateway/markdown.ts";
import { useI18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/agents.ts";
import { fetchChatHistory } from "../../rpc/chat.ts";
import type { ChatMessageRow } from "../../rpc/chat.ts";
import { sendRoomMessage } from "../../rpc/coordination.ts";
import { subscribeSessionMessages, unsubscribeSessionMessages } from "../../rpc/sessions.ts";
import { useStores } from "../../state/stores-context.tsx";
import { RunActivity } from "../bot/run/RunActivity.tsx";
import { DissolveSheet, MembersDrawer, RenameSheet } from "./RoomDrawers.tsx";

// One room (spec §5.7): the header (back, name, member avatars, the 默认发给 badge, the
// ⋯ menu), the merged timeline over every member's room session (§7.5: dedup of the user's
// broadcast, the A → B relay rows) and the composer with @-member chips. The member sessions
// are read with one chat.history each + sessions.messages.subscribe; the runs of those
// sessions are already folded in the bots store.

export function RoomPage({ roomId }: { roomId: string }) {
  const { t } = useI18n();
  const stores = useStores();
  const connection = useGatewayConnection();
  const layout = useLayout();
  // The back-to-list button is the phone's and the narrow layout's list→page step (spec §14.2);
  // from 960 the room list stands in the selector column, and a back button would point at what
  // is already beside the page.
  const ownBack = layout === "phone" || layout === "narrow";
  const connected = connection.status === "connected";
  const bots = stores.bots();
  const room = stores.coordination((state) => state.rooms.find((entry) => entry.id === roomId));

  const nameOf = useMemo(() => {
    const map = new Map(bots.bots.map((bot) => [bot.id, bot.name || bot.id]));
    return (id: string) => map.get(id) ?? id;
  }, [bots.bots]);

  const { rowsBySession, finals, relays } = useRoomTimeline(room, connection.request, connected);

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

  // Header menu + the three sheets it opens.
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [dissolving, setDissolving] = useState(false);

  if (!room) {
    return (
      <section className="page page-room" data-route="room">
        <header className="room-header">
          {ownBack ? (
            <button
              type="button"
              className="room-header__back"
              aria-label={t("room.back")}
              onClick={() => navigate("room")}
            >
              <ChevronLeft size={22} aria-hidden />
            </button>
          ) : null}
          <span className="room-header__name">{roomId}</span>
        </header>
        <p className="page-rooms__empty">{t("room.missing")}</p>
      </section>
    );
  }

  return (
    <section className="page page-room" data-route="room">
      <header className="room-header">
        {ownBack ? (
          <button
            type="button"
            className="room-header__back"
            aria-label={t("room.back")}
            data-testid="room-back"
            onClick={() => navigate("room")}
          >
            <ChevronLeft size={22} aria-hidden />
          </button>
        ) : null}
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
      <div className="room-timeline" data-testid="room-timeline">
        {entries.length === 0 ? <p className="timeline__empty">{t("room.emptyTimeline")}</p> : null}
        {entries.map((entry, index) => {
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
          return (
            <RunActivity
              key={entry.runId}
              entry={entry}
              retry={null}
              onRetry={undefined}
              speaker={entry.run.botId ? nameOf(entry.run.botId) : undefined}
            />
          );
        })}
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
  return (
    <div
      className={`bubble ${mine ? "bubble--user" : "bubble--assistant"} room-bubble`}
      data-testid={mine ? "room-user-bubble" : "room-bot-bubble"}
      data-bot={mine ? undefined : (entry.botId ?? undefined)}
    >
      <span className="room-bubble__who">
        <span aria-hidden className="room-card__avatar">
          {mine
            ? t("room.you").slice(0, 1)
            : (nameOf(entry.botId ?? "") || "?").slice(0, 1).toUpperCase()}
        </span>
        <span className="room-bubble__name">
          {mine ? t("room.you") : nameOf(entry.botId ?? "")}
        </span>
        {mine && entry.sentTo.length > 1 ? (
          <span className="room-bubble__sent-to" data-testid="room-sent-to">
            {t("room.sentTo", { names: entry.sentTo.map(nameOf).join("、") })}
          </span>
        ) : null}
      </span>
      {/* A reply is markdown like every other surface (the bot page uses the same renderer);
          plain text used to show the asterisks and backticks raw. */}
      <div
        className="bubble__markdown"
        dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(entry.text) }}
      />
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
            <span key={id} className="composer__handoff-chip">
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
} {
  const [rowsBySession, setRowsBySession] = useState<Record<string, ChatMessageRow[]>>({});
  const [finals, setFinals] = useState<Record<string, { text: string }>>({});
  const [relays, setRelays] = useState<RoomRelayEntry[]>([]);
  const relaysRef = useRef<RoomRelayEntry[]>([]);
  relaysRef.current = relays;

  // The key set is cached by its hash: every coordination.changed replaces the rooms array
  // with new objects, and without this both effects below would tear down and re-pull on an
  // unrelated handoff completing elsewhere (review finding).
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

  // Live mirrors: session.message merges rows; chat final records the turn's text; the agent
  // tool start with name === "sessions_send" becomes a relay row (§7.5).
  useEffect(() => {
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
    const offChat = gatewayEventBus.on("chat", (payload) => {
      const data = (payload ?? {}) as {
        sessionKey?: string;
        state?: string;
        runId?: string;
        message?: { content?: unknown; timestamp?: number };
      };
      if (data.state !== "final" || !data.sessionKey || !sessionKeys.includes(data.sessionKey)) {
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
    return () => {
      offMessage();
      offChat();
      offAgent();
    };
  }, [sessionKeys]);

  return { rowsBySession, finals, relays };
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

import { Pencil, Pin, Plus, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { getGatewayConnection } from "../../../app/gateway-connection.ts";
import { appRouter } from "../../../app/router.ts";
import { formatRelative, sessionBusy } from "../../../domain/bot-status.ts";
import {
  groupSessions,
  listableSessions,
  roomSessionKeysOf,
  searchSessions,
  type SessionBucket,
  type SessionListEntry,
} from "../../../domain/session-list.ts";
import { useI18n } from "../../../i18n/index.ts";
import type { GatewayRequest } from "../../../rpc/agents.ts";
import { abortChat } from "../../../rpc/chat.ts";
import {
  compactSession,
  createSession,
  deleteSession,
  patchSession,
  resetSession,
} from "../../../rpc/sessions.ts";
import { requestHistoryReload } from "../../../state/chatStore.ts";
import { useConnectionStore } from "../../../state/connectionStore.ts";
import { newTopicStarted } from "../../../state/new-topic.ts";
import { useStores } from "../../../state/stores-context.tsx";
import { useCurrentUiUser } from "../../../state/uiUserStore.ts";

// The info rail's 会话 tab (operator 2026-12-22): the sessions under this bot — its own
// conversation first, the ones opened from here next — plus the commands used most on the open
// one. The list reads the session rows the store already holds (they follow `sessions.changed`),
// so a session opened, named or deleted in another tab shows up here by itself.
// 搜索、置顶与按天分组 (chat-parity C4, 2026-12-28): the box finds a conversation by its name
// or by what was said last in it; a pinned one stays on top (the gateway keeps the mark, so it
// is there after a reload); the rest stand under today / yesterday / earlier.

type Busy = "create" | "rename" | "delete" | "new" | "reset" | "compact" | "stop" | "pin";

const GROUP_KEY: Record<SessionBucket, string> = {
  pinned: "info.groupPinned",
  today: "info.groupToday",
  yesterday: "info.groupYesterday",
  earlier: "info.groupEarlier",
};

function errorText(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text.replace(/^Error:\s*/, "").slice(0, 200);
}

export function SessionsTab({ botId, sessionKey }: { botId: string; sessionKey: string }) {
  const { t } = useI18n();
  const stores = useStores();
  const rows = stores.bots((state) => state.rows);
  const runs = stores.bots((state) => state.runs);
  const rooms = stores.coordination((state) => state.rooms);
  const connected = useConnectionStore((state) => state.status) === "connected";
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  /** 清空上下文 was pressed once: the question stands in for the button until answered. */
  const [askingReset, setAskingReset] = useState(false);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** What the search box holds; the list shows the conversations that say it. */
  const [query, setQuery] = useState("");

  const mainTitle = t("info.mainSession");
  const untitledTitle = t("info.untitledSession");
  const currentUser = useCurrentUiUser();
  const now = Date.now();
  const sessions = useMemo(
    () =>
      listableSessions({
        rows,
        botId,
        roomSessionKeys: roomSessionKeysOf(rooms),
        mainTitle,
        untitledTitle,
        user: currentUser,
        now,
      }),
    [rows, botId, rooms, mainTitle, untitledTitle, currentUser, now],
  );
  const openRow = rows[sessionKey];
  // A run in flight, or a row that says so and is not older than any run can last.
  const openRuns = Object.values(runs).filter((run) => run.sessionKey === sessionKey);
  const running = sessionBusy(openRow, openRuns, now);
  const groups = useMemo(
    () => groupSessions(searchSessions(sessions, query), now),
    [sessions, query, now],
  );
  // The connection's `request` is a method: it is handed on as a call, never detached (a bare
  // `connection.request` has no `this` and throws before anything reaches the gateway).
  const request: GatewayRequest = (method, params) =>
    getGatewayConnection().request(method, params);

  /** Every request below goes through here: one in flight, its failure said inline. */
  const run = async (kind: Busy, work: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    setNote(null);
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const open = (entry: Pick<SessionListEntry, "key" | "main">) =>
    appRouter.navigate("bot", entry.main ? { id: botId } : { id: botId, session: entry.key });

  const create = () =>
    run("create", async () => {
      const key = await createSession(request, { agentId: botId });
      open({ key, main: false });
    });

  const rename = (key: string) =>
    run("rename", async () => {
      const trimmed = name.trim();
      // An empty name clears the one the session had; the gateway titles it again by itself.
      await patchSession(request, { key, label: trimmed ? trimmed : null });
      setRenaming(null);
    });

  const remove = (key: string) =>
    run("delete", async () => {
      await deleteSession(request, { key });
      setDeleting(null);
      // The open conversation is the one that was deleted: back to the bot's own.
      if (key === sessionKey) {
        appRouter.navigate("bot", { id: botId });
      }
    });

  const newTopic = () =>
    run("new", async () => {
      await resetSession(request, { key: sessionKey, reason: "new" });
      // The same thing `/new` does on the page: the rows go and a divider stands at the top.
      newTopicStarted(stores, sessionKey);
      setAskingReset(false);
    });

  const clearContext = () =>
    run("reset", async () => {
      await resetSession(request, { key: sessionKey, reason: "reset" });
      // The gateway's context is gone; the page pulls what it holds now (nothing) in its place.
      stores.chat.setState(requestHistoryReload);
      setAskingReset(false);
    });

  const compact = () =>
    run("compact", async () => {
      const result = await compactSession(request, { key: sessionKey });
      setNote(
        result.compacted
          ? t("info.compactDone")
          : t("info.compactSkipped", { reason: result.reason ?? "" }),
      );
    });

  const stop = () =>
    run("stop", async () => {
      await abortChat(request, { sessionKey });
    });

  // 置顶: the gateway keeps the mark on the session and says so through `sessions.changed`;
  // the row moves on its own when that frame lands.
  const pin = (entry: SessionListEntry) =>
    run("pin", async () => {
      await patchSession(request, { key: entry.key, pinned: !entry.pinned });
    });

  const idle = busy === null && connected;

  const sessionRow = (entry: SessionListEntry) => {
    const current = entry.key === sessionKey;
    return (
      <li
        key={entry.key}
        className={`info-session${current ? " is-current" : ""}`}
        data-testid="info-session"
        data-current={current ? "true" : "false"}
      >
        {renaming === entry.key ? (
          <form
            className="info-session__edit"
            data-testid="session-rename-form"
            onSubmit={(event) => {
              event.preventDefault();
              void rename(entry.key);
            }}
          >
            <input
              className="info-session__input"
              aria-label={t("info.sessionNameLabel")}
              placeholder={t("info.sessionNamePlaceholder")}
              value={name}
              autoFocus
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setRenaming(null);
                }
              }}
            />
            <button
              type="submit"
              className="btn btn-push"
              data-testid="session-rename-save"
              disabled={busy !== null}
            >
              {t("action.save")}
            </button>
            <button
              type="button"
              className="btn"
              data-testid="session-rename-cancel"
              onClick={() => setRenaming(null)}
            >
              {t("action.cancel")}
            </button>
          </form>
        ) : (
          <div className="info-session__row">
            <button
              type="button"
              className="info-session__open touch-hit"
              aria-current={current ? "page" : undefined}
              data-testid="session-open"
              onClick={() => open(entry)}
            >
              <span className="info-session__name">
                {entry.pinned ? (
                  // Said by the heading too; this one stays when the acts are out of sight.
                  <span className="info-session__pin-mark" aria-hidden="true">
                    <Pin />
                  </span>
                ) : null}
                {entry.title}
              </span>
              <span className="info-session__meta">
                {entry.updatedAt > 0 ? formatRelative(entry.updatedAt, now, t) : ""}
                {entry.running ? ` · ${t("bot.state.working")}` : ""}
              </span>
            </button>
            {entry.main ? null : (
              <span className="info-session__actions">
                <button
                  type="button"
                  className={`info-session__act info-session__pin touch-hit${entry.pinned ? " is-pinned" : ""}`}
                  aria-label={entry.pinned ? t("info.unpinSession") : t("info.pinSession")}
                  aria-pressed={entry.pinned ? "true" : "false"}
                  data-testid="session-pin"
                  disabled={!idle}
                  onClick={() => void pin(entry)}
                >
                  <Pin aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="info-session__act touch-hit"
                  aria-label={t("info.renameSession")}
                  data-testid="session-rename"
                  disabled={!idle}
                  onClick={() => {
                    // The name the user gave, not a title the gateway derived.
                    setName(rows[entry.key]?.label ?? "");
                    setRenaming(entry.key);
                  }}
                >
                  <Pencil aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="info-session__act touch-hit"
                  aria-label={t("info.deleteSession")}
                  data-testid="session-delete"
                  disabled={!idle}
                  onClick={() => setDeleting(entry.key)}
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </span>
            )}
          </div>
        )}
        {deleting === entry.key ? (
          <div
            className="info-session__ask"
            role="group"
            aria-label={t("info.deleteSessionAsk")}
            data-testid="session-delete-ask"
          >
            <span>{t("info.deleteSessionAsk")}</span>
            <button
              type="button"
              className="btn btn-push"
              data-variant="danger"
              data-testid="session-delete-yes"
              disabled={busy !== null}
              onClick={() => void remove(entry.key)}
            >
              {t("info.deleteSession")}
            </button>
            <button
              type="button"
              className="btn"
              data-testid="session-delete-no"
              onClick={() => setDeleting(null)}
            >
              {t("action.cancel")}
            </button>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <div className="info-panel__body" data-testid="info-sessions">
      <button
        type="button"
        className="btn btn-push info-sessions__new"
        data-testid="session-new"
        disabled={!idle}
        onClick={() => void create()}
      >
        <Plus aria-hidden="true" />
        {t("info.newSession")}
      </button>
      <div className="info-sessions__search">
        <Search aria-hidden="true" />
        <input
          type="search"
          className="info-sessions__input"
          aria-label={t("info.sessionSearch")}
          placeholder={t("info.sessionSearch")}
          value={query}
          data-testid="session-search"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {groups.length === 0 ? (
        <p className="info-empty" role="status" data-testid="session-search-empty">
          {t("info.sessionSearchEmpty")}
        </p>
      ) : null}
      <div className="info-sessions">
        {groups.map((group) => {
          const heading = t(GROUP_KEY[group.bucket]);
          return (
            <section key={group.bucket} className="info-sessions__section" aria-label={heading}>
              <div className="info-sessions__group" data-testid="session-group">
                {heading}
              </div>
              <ul className="info-sessions__list">
                {group.entries.map((entry) => sessionRow(entry))}
              </ul>
            </section>
          );
        })}
      </div>
      <div className="info-section">{t("info.commands")}</div>
      <div className="info-commands">
        <button
          type="button"
          className="info-cmd touch-hit"
          data-testid="cmd-new-topic"
          disabled={!idle}
          title={t("info.cmdNewTopicHint")}
          onClick={() => void newTopic()}
        >
          {t("action.newTopic")}
        </button>
        {askingReset ? (
          <div
            className="info-session__ask info-session__ask--command"
            role="group"
            aria-label={t("composer.resetAsk")}
            data-testid="cmd-reset-ask"
          >
            <span>{t("composer.resetAsk")}</span>
            <button
              type="button"
              className="btn btn-push"
              data-variant="danger"
              data-testid="cmd-reset-yes"
              disabled={busy !== null}
              onClick={() => void clearContext()}
            >
              {t("composer.resetYes")}
            </button>
            <button
              type="button"
              className="btn"
              data-testid="cmd-reset-no"
              onClick={() => setAskingReset(false)}
            >
              {t("action.cancel")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="info-cmd touch-hit"
            data-testid="cmd-reset"
            disabled={!idle}
            title={t("info.cmdResetHint")}
            onClick={() => setAskingReset(true)}
          >
            {t("info.cmdReset")}
          </button>
        )}
        <button
          type="button"
          className="info-cmd touch-hit"
          data-testid="cmd-compact"
          disabled={!idle}
          title={t("info.cmdCompactHint")}
          onClick={() => void compact()}
        >
          {t("info.cmdCompact")}
        </button>
        <button
          type="button"
          className="info-cmd touch-hit"
          data-testid="cmd-stop"
          disabled={!idle || !running}
          onClick={() => void stop()}
        >
          {t("action.stop")}
        </button>
      </div>
      {error ? (
        <p className="composer__error" role="alert" data-testid="sessions-error">
          {t("composer.sendFailed", { error })}
        </p>
      ) : null}
      {note ? (
        <p className="info-empty" role="status" data-testid="sessions-note">
          {note}
        </p>
      ) : null}
    </div>
  );
}

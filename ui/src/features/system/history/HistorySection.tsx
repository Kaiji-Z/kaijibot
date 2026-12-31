import { useEffect, useMemo, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  branchCompactionCheckpoint,
  compactSession,
  deleteSession,
  fetchCompactionCheckpoints,
  fetchSessionMessages,
  fetchSessions,
  restoreCompactionCheckpoint,
  type CompactionCheckpoint,
  type SessionRow,
  type TranscriptMessage,
} from "../../../rpc/system-data.ts";

// 系统 › 历史 (T5.4, the old history tab): the session list with a client-side key/label
// search, the transcript preview (sessions.get, last 200 messages) and delete with confirm.
// NEW over the old page: the compaction-checkpoint panel — list a session's checkpoints
// (sessions.compaction.list) and branch / restore from one (both behind a confirm), showing
// the resulting session key and refreshing the list.

function messageText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        const record = part as Record<string, unknown> | null;
        return typeof record?.text === "string" ? record.text : "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

type ConfirmKind = "delete" | "branch" | "restore";

export function HistorySection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<CompactionCheckpoint[] | null>(null);
  const [cpLoading, setCpLoading] = useState(false);
  const [confirming, setConfirming] = useState<{ kind: ConfirmKind; checkpointId?: string } | null>(
    null,
  );
  const [result, setResult] = useState<string | null>(null);
  const [compacting, setCompacting] = useState(false);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const load = () => {
    setLoading(true);
    setError(null);
    fetchSessions(request)
      .then((rows) => {
        setSessions(rows);
        setResult(null);
        setCheckpoints(null);
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    load();
  }, [connected, request]);

  /** Only the answer for the session picked last may land: a slow transcript for a session picked
   *  before it used to arrive on top and render under the newer selection (review 2026-12-23). */
  const pickTokenRef = useRef(0);

  const openSession = (key: string) => {
    if (selected === key) {
      return;
    }
    const token = ++pickTokenRef.current;
    setSelected(key);
    setMessages([]);
    setCheckpoints(null);
    setConfirming(null);
    setResult(null);
    fetchSessionMessages(request, key)
      .then((rows) => {
        if (pickTokenRef.current === token) {
          setMessages(rows);
        }
      })
      .catch(() => {
        if (pickTokenRef.current === token) {
          setMessages([]);
        }
      });
  };

  const loadCheckpoints = (key: string) => {
    if (checkpoints !== null) {
      setCheckpoints(null);
      setConfirming(null);
      return;
    }
    const token = ++pickTokenRef.current;
    setCpLoading(true);
    fetchCompactionCheckpoints(request, key)
      .then((next) => {
        if (pickTokenRef.current === token) {
          setCheckpoints(next);
        }
      })
      .catch((cause: unknown) => {
        if (pickTokenRef.current === token) {
          setError(shortError(cause));
        }
      })
      .finally(() => {
        if (pickTokenRef.current === token) {
          setCpLoading(false);
        }
      });
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return sessions;
    }
    return sessions.filter(
      (row) =>
        row.key.toLowerCase().includes(q) ||
        (row.label ?? row.displayName ?? "").toLowerCase().includes(q),
    );
  }, [sessions, query]);

  const act = () => {
    if (!selected || !confirming) {
      return;
    }
    const kind = confirming.kind;
    const checkpointId = confirming.checkpointId;
    setConfirming(null);
    setError(null);
    const call =
      kind === "delete"
        ? deleteSession(request, selected).then(() => {
            setSelected(null);
            setMessages([]);
            setCheckpoints(null);
            load();
            return null;
          })
        : kind === "branch" && checkpointId
          ? branchCompactionCheckpoint(request, selected, checkpointId)
          : checkpointId
            ? restoreCompactionCheckpoint(request, selected, checkpointId)
            : Promise.reject(new Error("missing checkpoint"));
    call
      .then((res) => {
        if (res && typeof res === "object" && "key" in res) {
          const key = (res as { key?: unknown }).key;
          if (typeof key === "string") {
            setResult(t("history.compactionDone", { key }));
          }
          load();
        }
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  const compactNow = () => {
    if (!selected) {
      return;
    }
    setCompacting(true);
    setError(null);
    compactSession(request, selected)
      .then((res) => {
        if (res.compacted) {
          setResult(
            typeof res.tokensBefore === "number" && typeof res.tokensAfter === "number"
              ? t("history.compactTokens", {
                  before: String(res.tokensBefore),
                  after: String(res.tokensAfter),
                })
              : t("history.compactDone2"),
          );
        } else {
          setResult(t("history.compactSkipped", { reason: res.reason ?? "" }));
        }
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setCompacting(false));
  };

  const selectedRow = sessions.find((row) => row.key === selected) ?? null;

  return (
    <div className="history-section" data-testid="system-history">
      <div className="history-toolbar">
        <input
          className="history-search"
          placeholder={t("history.searchPlaceholder")}
          value={query}
          data-testid="history-search"
          onChange={(event) => setQuery(event.target.value)}
        />
        <Button size="sm" data-testid="history-refresh" onClick={load} disabled={loading}>
          {t("system.refresh")}
        </Button>
      </div>

      {error ? <p className="history-error">{error}</p> : null}
      {result ? <p className="history-result">{result}</p> : null}
      {loading && sessions.length === 0 ? (
        <p className="history-loading">{t("system.loading")}</p>
      ) : null}
      {!loading && filtered.length === 0 ? (
        <p className="history-empty" data-testid="history-empty">
          {t("history.empty")}
        </p>
      ) : null}

      {sessions.length === 0 ? null : (
        <div className="history-layout" data-testid="history-layout">
          <div className="history-list">
            {filtered.map((row) => (
              <button
                key={row.key}
                type="button"
                className={selected === row.key ? "history-row history-row--on" : "history-row"}
                data-testid={`history-row-${row.key}`}
                onClick={() => openSession(row.key)}
              >
                <span className="history-row__key">{row.label || row.displayName || row.key}</span>
                <span className="history-row__meta">
                  {row.key !== (row.label || row.displayName) ? row.key : ""}
                  {row.updatedAt ? ` · ${new Date(row.updatedAt).toLocaleString()}` : ""}
                  {typeof row.totalTokens === "number" ? ` · ${row.totalTokens} tok` : ""}
                </span>
              </button>
            ))}
          </div>

          {selected ? (
            <div className="history-detail" data-testid="history-detail">
              <p className="history-detail__head">
                <strong>{selectedRow?.label || selected}</strong>
                {confirming === null ? (
                  <>
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid="history-delete"
                      onClick={() => setConfirming({ kind: "delete" })}
                    >
                      {t("history.delete")}
                    </Button>
                    <Button
                      size="sm"
                      data-testid="history-compact"
                      onClick={compactNow}
                      disabled={compacting}
                    >
                      {compacting ? t("system.loading") : t("history.compactNow")}
                    </Button>
                    <Button
                      size="sm"
                      data-testid="history-checkpoints"
                      onClick={() => loadCheckpoints(selected)}
                    >
                      {checkpoints === null
                        ? t("history.showCheckpoints")
                        : t("history.hideCheckpoints")}
                    </Button>
                  </>
                ) : null}
              </p>

              {confirming?.kind === "delete" ? (
                <div className="history-confirm" data-testid="history-confirm-delete">
                  <p>{t("history.deleteConfirm")}</p>
                  <div className="history-confirm__actions">
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid="history-delete-yes"
                      onClick={act}
                    >
                      {t("history.confirmYes")}
                    </Button>
                    <Button size="sm" onClick={() => setConfirming(null)}>
                      {t("history.confirmNo")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {cpLoading ? <p className="history-loading">{t("system.loading")}</p> : null}
              {checkpoints !== null ? (
                <div className="history-checkpoints" data-testid="history-checkpoints-panel">
                  <p className="history-checkpoints__title">{t("history.checkpoints")}</p>
                  {checkpoints.length === 0 ? (
                    <p className="history-empty">{t("history.noCheckpoints")}</p>
                  ) : (
                    checkpoints.map((cp) => (
                      <div key={cp.checkpointId} className="history-checkpoint">
                        <p className="history-checkpoint__meta">
                          <span className="history-checkpoint__time">
                            {cp.createdAt ? new Date(cp.createdAt).toLocaleString() : "—"}
                          </span>
                          {cp.reason ? (
                            <span className="history-checkpoint__reason">{cp.reason}</span>
                          ) : null}
                          {typeof cp.tokensBefore === "number" ? (
                            <span>
                              {cp.tokensBefore}
                              {typeof cp.tokensAfter === "number"
                                ? ` → ${cp.tokensAfter}`
                                : ""} tok
                            </span>
                          ) : null}
                        </p>
                        {cp.summary ? (
                          <p className="history-checkpoint__summary">{cp.summary}</p>
                        ) : null}
                        {confirming?.kind && confirming.checkpointId === cp.checkpointId ? (
                          <div className="history-confirm">
                            <p>
                              {confirming.kind === "branch"
                                ? t("history.branchConfirm")
                                : t("history.restoreConfirm")}
                            </p>
                            <div className="history-confirm__actions">
                              <Button
                                size="sm"
                                variant="danger"
                                data-testid={`history-${confirming.kind}-yes`}
                                onClick={act}
                              >
                                {t("history.confirmYes")}
                              </Button>
                              <Button size="sm" onClick={() => setConfirming(null)}>
                                {t("history.confirmNo")}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="history-checkpoint__actions">
                            <Button
                              size="sm"
                              data-testid={`history-branch-${cp.checkpointId}`}
                              onClick={() =>
                                setConfirming({ kind: "branch", checkpointId: cp.checkpointId })
                              }
                            >
                              {t("history.branch")}
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              data-testid={`history-restore-${cp.checkpointId}`}
                              onClick={() =>
                                setConfirming({ kind: "restore", checkpointId: cp.checkpointId })
                              }
                            >
                              {t("history.restore")}
                            </Button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              ) : null}

              <div className="history-messages" data-testid="history-messages">
                {messages.length === 0 ? (
                  <p className="history-empty">{t("history.noMessages")}</p>
                ) : (
                  messages.map((message, index) => (
                    <p
                      key={index}
                      className={
                        message.role === "user"
                          ? "history-message history-message--user"
                          : "history-message"
                      }
                    >
                      <span className="history-message__role">{message.role ?? "?"}</span>
                      <span className="history-message__text">{messageText(message.content)}</span>
                    </p>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="history-detail history-detail--empty">
              <p className="history-empty">{t("history.selectOne")}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

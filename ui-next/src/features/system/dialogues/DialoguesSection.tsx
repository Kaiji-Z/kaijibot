import { useEffect, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchDialogueContent,
  fetchDialoguesList,
  type DialogueAgentList,
} from "../../../rpc/system-data.ts";

// 系统 › 对话日志 (T5.3, the old dialogues tab): session log files grouped by agent
// (dialogues.list), click a file to load its content (dialogues.get). Content stays
// collapsed per file; Refresh reloads the whole list.

function formatSize(size: unknown): string {
  if (typeof size !== "number" || !Number.isFinite(size)) {
    return "";
  }
  if (size >= 1024 * 1024) {
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (size >= 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${size} B`;
}

export function DialoguesSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [agents, setAgents] = useState<DialogueAgentList[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<{ agentId: string; filename: string } | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  /** Only the newest open() may write content (stale-response guard). */
  const contentTokenRef = useRef(0);

  const load = () => {
    setLoading(true);
    setError(null);
    fetchDialoguesList(request)
      .then((list) => {
        setAgents(list);
        setOpenFile(null);
        setContent(null);
      })
      .catch((cause: unknown) =>
        setError(
          String(cause)
            .replace(/^Error:\s*/, "")
            .slice(0, 220),
        ),
      )
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    load();
  }, [connected, request]);

  const open = async (agentId: string, filename: string) => {
    if (openFile?.agentId === agentId && openFile.filename === filename) {
      setOpenFile(null);
      setContent(null);
      setContentError(null);
      return;
    }
    setOpenFile({ agentId, filename });
    setContent(null);
    setContentError(null);
    setContentLoading(true);
    // Opening file A (slow, large) then file B must not leave A's text under B's header —
    // only the newest request may land (review finding).
    const token = ++contentTokenRef.current;
    try {
      const next = await fetchDialogueContent(request, agentId, filename);
      if (contentTokenRef.current !== token) {
        return;
      }
      if (next === null) {
        setContentError(t("dialogues.emptyContent"));
      } else {
        setContent(next);
      }
    } catch (cause) {
      if (contentTokenRef.current !== token) {
        return;
      }
      setContentError(
        String(cause)
          .replace(/^Error:\s*/, "")
          .slice(0, 220),
      );
    } finally {
      if (contentTokenRef.current === token) {
        setContentLoading(false);
      }
    }
  };

  const total = agents.reduce((sum, agent) => sum + agent.dialogues.length, 0);

  return (
    <div className="dialogues-section" data-testid="system-dialogues">
      <div className="dialogues-section__toolbar">
        <p className="dialogues-section__count">
          {t("dialogues.count", { count: String(total), agents: String(agents.length) })}
        </p>
        <button
          type="button"
          className="btn"
          data-testid="dialogues-refresh"
          onClick={load}
          disabled={loading}
        >
          {t("system.refresh")}
        </button>
      </div>

      {error ? (
        <div className="dialogues-error" data-testid="dialogues-error">
          <p>{error}</p>
          <button type="button" className="btn" onClick={load}>
            {t("dialogues.retry")}
          </button>
        </div>
      ) : null}

      {loading && !error ? <p className="dialogues-loading">{t("system.loading")}</p> : null}

      {!loading && !error && total === 0 ? (
        <p className="dialogues-empty" data-testid="dialogues-empty">
          {t("dialogues.empty")}
        </p>
      ) : null}

      {agents
        .filter((agent) => agent.dialogues.length > 0)
        .map((agent) => (
          <div key={agent.agentId} className="dialogues-group" data-testid="dialogues-group">
            <p className="dialogues-group__head">
              <strong>{agent.agentId}</strong>
              {agent.workspace ? (
                <span className="dialogues-group__workspace">{agent.workspace}</span>
              ) : null}
            </p>
            <div className="dialogues-group__files">
              {agent.dialogues.map((file) => {
                const isOpen =
                  openFile?.agentId === agent.agentId && openFile.filename === file.filename;
                return (
                  <div key={file.filename} className="dialogues-file">
                    <button
                      type="button"
                      className={
                        isOpen
                          ? "dialogues-file__row dialogues-file__row--open"
                          : "dialogues-file__row"
                      }
                      data-testid="dialogues-file"
                      onClick={() => void open(agent.agentId, file.filename)}
                    >
                      <span className="dialogues-file__name">{file.filename}</span>
                      <span className="dialogues-file__meta">
                        {[file.date, file.time].filter(Boolean).join(" ")}
                        {file.date || file.time ? " · " : ""}
                        {formatSize(file.size)}
                      </span>
                    </button>
                    {isOpen ? (
                      <div className="dialogues-file__body" data-testid="dialogues-content">
                        {contentLoading ? (
                          <p className="dialogues-loading">{t("system.loading")}</p>
                        ) : contentError ? (
                          <p className="dialogues-error">{contentError}</p>
                        ) : (
                          <pre className="dialogues-file__pre">{content}</pre>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
    </div>
  );
}

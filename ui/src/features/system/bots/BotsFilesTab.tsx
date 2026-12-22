import { useEffect, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { toSanitizedMarkdownHtml } from "../../../gateway/markdown.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchAgentFile,
  fetchAgentFilesList,
  saveAgentFile,
  type AgentFilesList,
} from "../../../rpc/system-data.ts";

// The bot files tab (T5.2, the old Files panel): agents.files.list tabs with a missing badge,
// the path line, a markdown Preview dialog with a fullscreen toggle, Reset, and Save (dirty
// only). Saving a missing file creates it in the agent's workspace.

export function BotsFilesTab({ agentId }: { agentId: string }) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [list, setList] = useState<AgentFilesList | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [base, setBase] = useState("");
  const [draft, setDraft] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadList = (wanted?: string | null) => {
    setLoading(true);
    setError(null);
    const token = ++contentTokenRef.current;
    fetchAgentFilesList(request, agentId)
      .then((next) => {
        setList(next);
        const known =
          wanted && next?.files.some((file) => file.name === wanted)
            ? wanted
            : (next?.files[0]?.name ?? null);
        setActive(known);
        if (known) {
          fetchAgentFile(request, agentId, known).then((content) => {
            if (contentTokenRef.current === token) {
              setBase(content ?? "");
              setDraft(content ?? "");
            }
          });
        } else {
          setBase("");
          setDraft("");
        }
      })
      .catch((cause: unknown) => setError(String(cause).slice(0, 200)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    setList(null);
    setActive(null);
    loadList(null);
  }, [agentId, connected, request]);

  const dirty = draft !== base;
  const activeEntry = list?.files.find((file) => file.name === active) ?? null;
  // A stale content response must not land: two quick tab clicks race, and without this the
  // slower one overwrote base/draft while `active` named the other file — editing then SAVED
  // file A's text into file B (review finding). Last token wins.
  const contentTokenRef = useRef(0);

  const select = (name: string) => {
    setActive(name);
    const token = ++contentTokenRef.current;
    fetchAgentFile(request, agentId, name)
      .then((content) => {
        if (contentTokenRef.current === token) {
          setBase(content ?? "");
          setDraft(content ?? "");
        }
      })
      .catch((cause: unknown) => setError(String(cause).slice(0, 200)));
  };

  const save = async () => {
    if (!active) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveAgentFile(request, agentId, active, draft);
      setBase(draft);
      // The save may have created a previously-missing file — refresh its entry.
      loadList(active);
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bots-files" data-testid="bots-files">
      <div className="bots-files__toolbar">
        {list ? <span className="bots-files__workspace mono">{list.workspace}</span> : null}
        <button
          type="button"
          className="btn"
          data-testid="bots-files-refresh"
          disabled={!connected || loading}
          onClick={() => loadList(active)}
        >
          {t("action.refresh")}
        </button>
      </div>
      {error ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
      {!list && loading ? <p className="system-empty">{t("action.loading")}</p> : null}
      {list && list.files.length === 0 ? (
        <p className="system-empty">{t("bots.filesEmpty")}</p>
      ) : null}
      {list && list.files.length > 0 ? (
        <>
          <div className="bots-files__tabs" role="tablist">
            {list.files.map((file) => (
              <button
                key={file.name}
                type="button"
                role="tab"
                aria-selected={file.name === active}
                className={`bots-files__tab${file.missing ? " is-missing" : ""}`}
                data-testid={`bots-file-${file.name}`}
                onClick={() => select(file.name)}
              >
                {file.name.replace(/\.md$/i, "")}
                {file.missing ? (
                  <span className="bots-files__missing">{t("bots.fileMissing")}</span>
                ) : null}
              </button>
            ))}
          </div>
          {activeEntry ? (
            <>
              <div className="bots-files__path mono">{activeEntry.path}</div>
              {activeEntry.missing ? (
                <p className="system-empty">{t("bots.fileWillCreate")}</p>
              ) : null}
              <div className="bots-files__actions">
                <button
                  type="button"
                  className="btn"
                  data-testid="bots-file-preview"
                  onClick={() => setPreviewOpen(true)}
                >
                  {t("bots.filePreview")}
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="bots-file-reset"
                  disabled={!dirty || busy}
                  onClick={() => setDraft(base)}
                >
                  {t("action.reset")}
                </button>
                <button
                  type="button"
                  className="btn btn--primary"
                  data-testid="bots-file-save"
                  disabled={!dirty || busy}
                  onClick={() => void save()}
                >
                  {t("action.save")}
                </button>
              </div>
              <textarea
                className="bots-files__editor mono"
                value={draft}
                data-testid="bots-file-editor"
                onChange={(event) => setDraft(event.target.value)}
              />
              {previewOpen ? (
                <div
                  className={`bots-preview${fullscreen ? " is-fullscreen" : ""}`}
                  data-testid="bots-file-preview-dialog"
                  role="dialog"
                >
                  <div className="bots-preview__bar">
                    <span className="mono">{activeEntry.name}</span>
                    <span className="bots-preview__spacer" />
                    <button
                      type="button"
                      className="btn"
                      data-testid="bots-file-preview-fullscreen"
                      onClick={() => setFullscreen((value) => !value)}
                    >
                      {fullscreen ? t("bots.previewCollapse") : t("bots.previewExpand")}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      data-testid="bots-file-preview-close"
                      onClick={() => setPreviewOpen(false)}
                    >
                      {t("action.close")}
                    </button>
                  </div>
                  <div
                    className="bots-preview__body"
                    // The sanitizer strips scripts/styles before this render (the gateway's sanitizer).
                    dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(draft) }}
                  />
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

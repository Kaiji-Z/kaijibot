import { useEffect, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Sheet } from "../../../components/Sheet.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  createAgent,
  deleteAgent,
  fetchAgentConfigContext,
  fetchAgentIdentity,
  fetchAgentsList,
  setDefaultAgent,
  updateAgent,
  type AgentConfigContext,
  type AgentIdentity,
  type AgentsListResult,
} from "../../../rpc/system-data.ts";
import { BotsFilesTab } from "./BotsFilesTab.tsx";
import { BotsModelTab } from "./BotsModelTab.tsx";
import { BotsToolsTab } from "./BotsToolsTab.tsx";

// 系统 › 机器人 (T5.2): the old agents tab's three panels (overview / files / tools), plus the
// three abilities the old UI never had — 新建 bot (agents.create), 改 bot (agents.update) and
// 删除 bot (agents.delete, the confirm states that files AND transcripts go with it unless the
// checkbox is cleared). The old cron panel belongs to 系统 › 定时任务 (T5.4); the old
// skills/channels panels were dead code (evidence R24 #15).

type BotsTab = "overview" | "model" | "files" | "tools";

const TAB_KEYS: ReadonlyArray<readonly [BotsTab, string]> = [
  ["overview", "bots.tabOverview"],
  ["model", "bots.tabModel"],
  ["files", "bots.tabFiles"],
  ["tools", "bots.tabTools"],
];

function modelLabel(model: unknown): string {
  if (typeof model === "string") {
    return model;
  }
  if (model && typeof model === "object") {
    const record = model as { primary?: unknown };
    if (typeof record.primary === "string") {
      return record.primary;
    }
  }
  return "—";
}

export function BotsSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [agents, setAgents] = useState<AgentsListResult | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<BotsTab>("overview");
  const [context, setContext] = useState<AgentConfigContext | null>(null);
  const [identity, setIdentity] = useState<AgentIdentity>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(true);
  const [form, setForm] = useState({ name: "", workspace: "", emoji: "" });

  const reloadAgents = (keep?: string | null) => {
    return fetchAgentsList(request).then((next) => {
      setAgents(next);
      const wanted = keep ?? next.defaultId ?? next.agents[0]?.id ?? null;
      setSelected((current) =>
        current && next.agents.some((a) => a.id === current) ? current : wanted,
      );
    });
  };

  /** Only the context of the bot still selected may land: a slow answer for the previous bot
   *  used to become this one's overview — and the base the edit confirm compares a workspace
   *  change against, so a real change could go unsent (review 2026-12-23). */
  const contextTokenRef = useRef(0);
  const contextForRef = useRef<string | null>(null);

  const reloadContext = (agentId: string | null) => {
    const token = ++contextTokenRef.current;
    if (!agentId) {
      contextForRef.current = null;
      setContext(null);
      setIdentity(null);
      return;
    }
    if (contextForRef.current !== agentId) {
      // Another bot: the previous one's model and skills must not stand under this one's name
      // while the answer is on its way.
      contextForRef.current = agentId;
      setContext(null);
      setIdentity(null);
    }
    fetchAgentConfigContext(request, agentId)
      .then((next) => {
        if (contextTokenRef.current === token) {
          setContext(next);
        }
      })
      .catch((cause: unknown) => {
        if (contextTokenRef.current === token) {
          setLoadError(String(cause).slice(0, 200));
        }
      });
    fetchAgentIdentity(request, agentId)
      .then((next) => {
        if (contextTokenRef.current === token) {
          setIdentity(next);
        }
      })
      .catch(() => {
        if (contextTokenRef.current === token) {
          setIdentity(null);
        }
      });
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    setLoadError(null);
    reloadAgents().catch((cause: unknown) => {
      if (!cancelled) {
        setLoadError(String(cause).slice(0, 200));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [connected, request]);

  useEffect(() => {
    if (!connected) {
      return;
    }
    reloadContext(selected);
  }, [selected, connected, request]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (cause) {
      setActionError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };

  const selectedAgent = agents?.agents.find((agent) => agent.id === selected) ?? null;
  const defaultId = agents?.defaultId ?? null;
  const entry = context?.entry ?? null;
  const workspace = entry?.workspace || selectedAgent?.workspace || "";

  return (
    <div className="bots-section" data-testid="system-bots">
      {loadError ? (
        <p className="composer__error" role="alert">
          {loadError}
        </p>
      ) : null}
      <div className="bots-section__toolbar">
        <button
          type="button"
          className="btn"
          data-testid="bots-refresh"
          disabled={!connected || busy}
          onClick={() => void run(async () => await reloadAgents(selected))}
        >
          {t("action.refresh")}
        </button>
        <button
          type="button"
          className="btn btn--primary"
          data-testid="bots-create"
          onClick={() => {
            setForm({ name: "", workspace: "", emoji: "" });
            setCreateOpen(true);
          }}
        >
          {t("bots.create")}
        </button>
      </div>

      <div className="bots-section__list">
        {(agents?.agents ?? []).map((agent) => (
          <button
            key={agent.id}
            type="button"
            className={`bots-card${agent.id === selected ? " is-selected" : ""}`}
            data-testid={`bots-card-${agent.id}`}
            onClick={() => setSelected(agent.id)}
          >
            <span className="bots-card__avatar" aria-hidden>
              {(agent.name ?? agent.id).slice(0, 1).toUpperCase()}
            </span>
            <span className="bots-card__body">
              <span className="bots-card__name">
                {agent.name ?? agent.id}
                {agent.id === defaultId ? (
                  <span className="bots-card__badge">{t("bots.defaultBadge")}</span>
                ) : null}
              </span>
              {/* The model, or that there is none; the workspace is in the detail (2027-01-01). */}
              <span className="bots-card__sub">
                {modelLabel(agent.model) !== "—" ? modelLabel(agent.model) : t("bots.noModel")}
              </span>
            </span>
          </button>
        ))}
        {agents && agents.agents.length === 0 ? (
          <p className="system-empty">{t("bots.empty")}</p>
        ) : null}
      </div>

      {selectedAgent ? (
        <div className="bots-detail" data-testid="bots-detail">
          <div className="bots-detail__tabs" role="tablist">
            {TAB_KEYS.map(([key, labelKey]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                data-testid={`bots-tab-${key}`}
                onClick={() => setTab(key)}
              >
                {t(labelKey)}
              </button>
            ))}
          </div>

          {tab === "overview" ? (
            <div className="bots-overview" data-testid="bots-overview">
              <div className="bots-kv-grid">
                <div className="bots-kv">
                  <span className="bots-kv__label">{t("bots.kvId")}</span>
                  <span className="bots-kv__value mono">{selectedAgent.id}</span>
                </div>
                <div className="bots-kv">
                  <span className="bots-kv__label">{t("bots.kvWorkspace")}</span>
                  <span className="bots-kv__value mono">{workspace || "—"}</span>
                </div>
                <div className="bots-kv">
                  <span className="bots-kv__label">{t("bots.kvModel")}</span>
                  <span className="bots-kv__value mono">
                    {modelLabel(entry?.model ?? selectedAgent.model)}
                  </span>
                </div>
                <div className="bots-kv">
                  <span className="bots-kv__label">{t("bots.kvIdentity")}</span>
                  <span className="bots-kv__value">
                    {identity
                      ? `${identity.emoji ?? ""} ${identity.name ?? ""}`.trim() || "—"
                      : "—"}
                  </span>
                </div>
                <div className="bots-kv">
                  <span className="bots-kv__label">{t("bots.kvSkills")}</span>
                  <span className="bots-kv__value">
                    {Array.isArray(entry?.skills)
                      ? t("bots.skillsCount", { n: String(entry!.skills!.length) })
                      : t("bots.skillsAll")}
                  </span>
                </div>
              </div>
              <div className="bots-detail__actions">
                <button
                  type="button"
                  className="btn"
                  data-testid="bots-copy-id"
                  onClick={() =>
                    void navigator.clipboard?.writeText(selectedAgent.id).catch(() => {})
                  }
                >
                  {t("bots.copyId")}
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="bots-set-default"
                  disabled={selectedAgent.id === defaultId || busy || !context?.snapshot}
                  onClick={() =>
                    void run(async () => {
                      await setDefaultAgent(request, selectedAgent.id);
                      await reloadAgents(selected);
                    })
                  }
                >
                  {selectedAgent.id === defaultId ? t("bots.isDefault") : t("bots.setDefault")}
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="bots-edit"
                  disabled={busy}
                  onClick={() => {
                    setForm({
                      name: selectedAgent.name ?? "",
                      workspace: workspace ?? "",
                      emoji: identity?.emoji ?? "",
                    });
                    setEditOpen(true);
                  }}
                >
                  {t("bots.edit")}
                </button>
                <button
                  type="button"
                  className="btn bots-delete"
                  data-testid="bots-delete"
                  disabled={busy || selectedAgent.id === defaultId}
                  title={
                    selectedAgent.id === defaultId
                      ? t("bots.deleteDefaultBlocked")
                      : t("bots.deleteTitle")
                  }
                  onClick={() => {
                    setDeleteFiles(true);
                    setDeleteOpen(true);
                  }}
                >
                  {t("bots.delete")}
                </button>
              </div>
              {actionError ? (
                <p className="composer__error" role="alert">
                  {actionError}
                </p>
              ) : null}
            </div>
          ) : null}

          {tab === "model" ? (
            <BotsModelTab
              agentId={selectedAgent.id}
              onSaved={() => void run(async () => await reloadAgents(selected))}
            />
          ) : null}
          {tab === "files" ? <BotsFilesTab agentId={selectedAgent.id} /> : null}
          {tab === "tools" ? (
            // Keyed by bot: the tab keeps its override lists in state, and the instance used to
            // be reused across bots — a slow answer for the previous bot became this one's lists,
            // and a save then wrote them onto the wrong bot (review 2026-12-23).
            <BotsToolsTab key={selectedAgent.id} agentId={selectedAgent.id} />
          ) : null}
        </div>
      ) : null}

      {/* 新建 bot — agents.create {name, workspace?, emoji?}; the gateway derives the id. */}
      <Sheet
        open={createOpen}
        onOpenChange={setCreateOpen}
        title={t("bots.create")}
        description={t("bots.createDesc")}
        footer={
          <>
            {actionError ? (
              <p className="composer__error" role="alert">
                {actionError}
              </p>
            ) : null}
            <button
              type="button"
              className="btn"
              data-testid="bots-create-cancel"
              onClick={() => setCreateOpen(false)}
            >
              {t("action.cancel")}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              data-testid="bots-create-confirm"
              // The gateway schema requires workspace (NonEmptyString) — an empty field used
              // to reach the wire and die as a raw TypeBox error (review finding).
              disabled={busy || !form.name.trim() || !form.workspace.trim()}
              onClick={() =>
                void run(async () => {
                  await createAgent(request, {
                    name: form.name.trim(),
                    ...(form.workspace.trim() ? { workspace: form.workspace.trim() } : {}),
                    ...(form.emoji.trim() ? { emoji: form.emoji.trim() } : {}),
                  });
                  setCreateOpen(false);
                  await reloadAgents();
                })
              }
            >
              {t("action.confirm")}
            </button>
          </>
        }
      >
        <label className="bots-form__field">
          <span>{t("bots.formName")}</span>
          <input
            value={form.name}
            data-testid="bots-create-name"
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </label>
        <label className="bots-form__field">
          <span>
            {t("bots.formWorkspace")}
            <em className="bots-form__required">{t("bots.formWorkspaceRequired")}</em>
          </span>
          <input
            value={form.workspace}
            data-testid="bots-create-workspace"
            required
            onChange={(event) => setForm({ ...form, workspace: event.target.value })}
          />
        </label>
        <label className="bots-form__field">
          <span>{t("bots.formEmoji")}</span>
          <input
            value={form.emoji}
            data-testid="bots-create-emoji"
            onChange={(event) => setForm({ ...form, emoji: event.target.value })}
          />
        </label>
      </Sheet>

      {/* 改 bot — agents.update {agentId, name?, workspace?, avatar?} (the card's new ability). */}
      <Sheet
        open={editOpen}
        onOpenChange={setEditOpen}
        title={t("bots.edit")}
        description={t("bots.editDesc", { id: selectedAgent?.id ?? "" })}
        footer={
          <>
            {actionError ? (
              <p className="composer__error" role="alert">
                {actionError}
              </p>
            ) : null}
            <button
              type="button"
              className="btn"
              data-testid="bots-edit-cancel"
              onClick={() => setEditOpen(false)}
            >
              {t("action.cancel")}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              data-testid="bots-edit-confirm"
              disabled={busy || !selectedAgent}
              onClick={() =>
                void run(async () => {
                  if (!selectedAgent) {
                    return;
                  }
                  await updateAgent(request, {
                    agentId: selectedAgent.id,
                    ...(form.name.trim() && form.name.trim() !== (selectedAgent.name ?? "")
                      ? { name: form.name.trim() }
                      : {}),
                    ...(form.workspace.trim() && form.workspace.trim() !== workspace
                      ? { workspace: form.workspace.trim() }
                      : {}),
                    ...(form.emoji.trim() && form.emoji.trim() !== (identity?.emoji ?? "")
                      ? { avatar: form.emoji.trim() }
                      : {}),
                  });
                  setEditOpen(false);
                  await reloadAgents(selected);
                  reloadContext(selected);
                })
              }
            >
              {t("action.confirm")}
            </button>
          </>
        }
      >
        <label className="bots-form__field">
          <span>{t("bots.formName")}</span>
          <input
            value={form.name}
            data-testid="bots-edit-name"
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </label>
        <label className="bots-form__field">
          <span>{t("bots.formWorkspace")}</span>
          <input
            value={form.workspace}
            data-testid="bots-edit-workspace"
            onChange={(event) => setForm({ ...form, workspace: event.target.value })}
          />
        </label>
        <label className="bots-form__field">
          <span>{t("bots.formEmoji")}</span>
          <input
            value={form.emoji}
            data-testid="bots-edit-emoji"
            onChange={(event) => setForm({ ...form, emoji: event.target.value })}
          />
        </label>
      </Sheet>

      {/* 删除 bot — agents.delete {agentId, deleteFiles}; default true = workspace + transcripts go. */}
      <Sheet
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t("bots.deleteTitle")}
        description={t("bots.deleteDesc", { name: selectedAgent?.name ?? selectedAgent?.id ?? "" })}
        footer={
          <>
            {actionError ? (
              <p className="composer__error" role="alert">
                {actionError}
              </p>
            ) : null}
            <button
              type="button"
              className="btn"
              data-testid="bots-delete-cancel"
              onClick={() => setDeleteOpen(false)}
            >
              {t("action.cancel")}
            </button>
            <button
              type="button"
              className="btn btn--danger"
              data-testid="bots-delete-confirm"
              disabled={busy || !selectedAgent}
              onClick={() =>
                void run(async () => {
                  if (!selectedAgent) {
                    return;
                  }
                  await deleteAgent(request, selectedAgent.id, deleteFiles);
                  setDeleteOpen(false);
                  await reloadAgents(null);
                })
              }
            >
              {t("bots.delete")}
            </button>
          </>
        }
      >
        <label className="bots-form__check">
          <input
            type="checkbox"
            checked={deleteFiles}
            data-testid="bots-delete-files"
            onChange={(event) => setDeleteFiles(event.target.checked)}
          />
          <span>{t("bots.deleteFiles")}</span>
        </label>
      </Sheet>
    </div>
  );
}

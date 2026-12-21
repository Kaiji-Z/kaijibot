import { useEffect, useMemo, useState } from "react";
import { getGatewayConnection } from "../../../app/gateway-connection.ts";
import { appRouter } from "../../../app/router.ts";
import { formatDuration, formatRelative } from "../../../domain/bot-status.ts";
import type { RunView } from "../../../domain/types.ts";
import { useI18n } from "../../../i18n/index.ts";
import { fetchSessionUsage, type SessionUsageInfo } from "../../../rpc/usage.ts";
import { useConnectionStore } from "../../../state/connectionStore.ts";
import { CoordinationTab } from "./coordination.tsx";

// §5.6's info rail: 概况 (model, channel binding from the config's bindings, the last 5 runs,
// subtask count), 协调 (the bot's handoffs, rooms and subtask lanes), 其他对话 (this bot's
// non-main sessions; one opens in the page with the banner), 用量 (this session's tokens and
// cost, last 7 days). Desktop: a third column; phone: a bottom drawer the header's ⓘ opens.

type Tab = "overview" | "coordination" | "threads" | "usage";

export type InfoPanelBot = {
  id: string;
  name: string;
  model?: string;
};

const TABS: Array<{ id: Tab; key: string }> = [
  { id: "overview", key: "info.overview" },
  { id: "coordination", key: "info.coordination" },
  { id: "threads", key: "info.threads" },
  { id: "usage", key: "info.usage" },
];

function formatTokens(
  n: number | undefined,
  t: (key: string, vars?: Record<string, string>) => string,
): string {
  if (typeof n !== "number") {
    return "—";
  }
  if (n >= 1000) {
    return t("info.thousand", { n: (n / 1000).toFixed(1) });
  }
  return String(n);
}

function formatCost(n: number | undefined): string {
  return typeof n === "number" ? `$${n.toFixed(4)}` : "—";
}

export function InfoPanel({
  botId,
  sessionKey,
  bot,
  runs,
}: {
  botId: string;
  sessionKey: string;
  bot?: InfoPanelBot;
  runs: RunView[];
}) {
  const { t } = useI18n();
  const connected = useConnectionStore((state) => state.status) === "connected";
  const [tab, setTab] = useState<Tab>("overview");
  return (
    <div className="info-panel" data-testid="info-panel">
      <div className="info-panel__tabs" role="tablist">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            className={`filter-chip${tab === entry.id ? " is-active" : ""}`}
            onClick={() => setTab(entry.id)}
          >
            {t(entry.key)}
          </button>
        ))}
      </div>
      {tab === "overview" ? (
        <OverviewTab botId={botId} bot={bot} runs={runs} connected={connected} />
      ) : null}
      {tab === "coordination" ? <CoordinationTab botId={botId} /> : null}
      {tab === "threads" ? <ThreadsTab botId={botId} connected={connected} /> : null}
      {tab === "usage" ? <UsageTab sessionKey={sessionKey} connected={connected} /> : null}
    </div>
  );
}

/** §7.8: the bot's channel binding, read from the config (read-only; edits live in 系统 › 配置). */
function useChannelBinding(botId: string, connected: boolean): { loaded: boolean; bound: boolean } {
  const [state, setState] = useState<{ loaded: boolean; bound: boolean }>({
    loaded: false,
    bound: false,
  });
  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const config = await getGatewayConnection().request<{
          agents?: { list?: Array<{ id?: unknown; bindings?: Record<string, unknown> }> };
        }>("config.get", {});
        // `agents.list` is an ARRAY of entries with `id` fields (session-utils.ts) — indexing
        // it by botId never matched, so the binding row never bound (review finding).
        const entry = config.agents?.list?.find((candidate) => candidate?.id === botId);
        const bindings = entry?.bindings ?? {};
        if (!cancelled) {
          setState({ loaded: true, bound: Object.keys(bindings).length > 0 });
        }
      } catch {
        if (!cancelled) {
          setState({ loaded: true, bound: false });
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [botId, connected]);
  return state;
}

function OverviewTab({
  botId,
  bot,
  runs,
  connected,
}: {
  botId: string;
  bot?: InfoPanelBot;
  runs: RunView[];
  connected: boolean;
}) {
  const { t } = useI18n();
  const binding = useChannelBinding(botId, connected);
  const recent = useMemo(
    () => runs.toSorted((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).slice(0, 5),
    [runs],
  );
  const subtasks = runs.reduce((sum, run) => sum + run.children.length, 0);
  const now = Date.now();
  return (
    <div className="info-panel__body" data-testid="info-overview">
      <div className="info-row">
        <span className="info-row__label">{t("info.model")}</span>
        <span>{bot?.model ?? t("info.modelDefault")}</span>
      </div>
      <div className="info-row">
        <span className="info-row__label">{t("info.channel")}</span>
        <span>
          {!binding.loaded
            ? t("info.loading")
            : binding.bound
              ? t("info.channelBound")
              : t("info.channelUnbound")}
        </span>
      </div>
      <div className="info-row">
        <span className="info-row__label">{t("info.subagentCount")}</span>
        <span>{subtasks}</span>
      </div>
      <div className="info-section">{t("info.recentRuns")}</div>
      {recent.length === 0 ? (
        <p className="info-empty">{t("info.noRuns")}</p>
      ) : (
        recent.map((run) => (
          <div key={run.runId} className="info-row" data-testid="info-run">
            <span className="info-row__label">
              {run.startedAt ? formatRelative(run.startedAt, now, t) : "—"}
            </span>
            <span>
              {t(`run.state.${run.state}`)}
              {run.endedAt && run.startedAt
                ? ` · ${formatDuration(run.endedAt - run.startedAt, t)}`
                : ""}
            </span>
          </div>
        ))
      )}
    </div>
  );
}

type ThreadRow = { key: string; displayName?: string };

function ThreadsTab({ botId, connected }: { botId: string; connected: boolean }) {
  const { t } = useI18n();
  const [threads, setThreads] = useState<ThreadRow[] | null>(null);
  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const payload = await getGatewayConnection().request<{
          sessions?: ThreadRow[];
        }>("sessions.list", { agentId: botId });
        if (!cancelled) {
          const main = `agent:${botId}:main`;
          setThreads((payload.sessions ?? []).filter((row) => row.key !== main));
        }
      } catch {
        if (!cancelled) {
          setThreads([]);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [botId, connected]);
  return (
    <div className="info-panel__body" data-testid="info-threads">
      {threads === null ? (
        <p className="info-empty">{t("info.loading")}</p>
      ) : threads.length === 0 ? (
        <p className="info-empty">{t("info.noThreads")}</p>
      ) : (
        threads.map((row) => (
          <button
            key={row.key}
            type="button"
            className="info-thread"
            data-testid="info-thread"
            onClick={() => appRouter.navigate("bot", { id: botId, session: row.key })}
          >
            <span className="info-thread__name">{row.displayName ?? row.key}</span>
            <span className="info-thread__key">{row.key}</span>
          </button>
        ))
      )}
    </div>
  );
}

function UsageTab({ sessionKey, connected }: { sessionKey: string; connected: boolean }) {
  const { t } = useI18n();
  const [usage, setUsage] = useState<SessionUsageInfo | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!connected) {
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const info = await fetchSessionUsage(
          (method, params) => getGatewayConnection().request(method, params),
          { sessionKey },
        );
        if (!cancelled) {
          setUsage(info);
        }
      } catch {
        if (!cancelled) {
          setFailed(true);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [sessionKey, connected]);

  return (
    <div className="info-panel__body" data-testid="info-usage">
      {failed ? (
        <p className="info-empty">{t("info.usageFailed")}</p>
      ) : usage === null ? (
        <p className="info-empty">{t("info.loading")}</p>
      ) : (
        <>
          <div className="info-row">
            <span className="info-row__label">{t("info.totalTokens")}</span>
            <span>{formatTokens(usage.totalTokens, t)}</span>
          </div>
          <div className="info-row">
            <span className="info-row__label">{t("info.totalCost")}</span>
            <span>{formatCost(usage.totalCost)}</span>
          </div>
          <div className="info-section">{t("info.usage7d")}</div>
          {usage.daily.length === 0 ? (
            <p className="info-empty">{t("info.noUsage")}</p>
          ) : (
            usage.daily.map((day) => (
              <div key={day.date} className="info-row" data-testid="info-usage-day">
                <span className="info-row__label">{day.date}</span>
                <span>
                  {formatTokens(day.tokens, t)}
                  {day.cost ? ` · $${day.cost.toFixed(4)}` : ""}
                </span>
              </div>
            ))
          )}
        </>
      )}
    </div>
  );
}

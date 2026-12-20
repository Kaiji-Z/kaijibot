import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import { fetchHealthSummary, type HealthSummaryView } from "../../../rpc/health.ts";

// 系统 › 概览 (§5.9): the gateway's health at a glance — server version, channels with their
// state, agents with session counts, and the session total. The `health` RPC is new surface
// for the UI (the old one never called it).

export function OverviewSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const [health, setHealth] = useState<HealthSummaryView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = () => {
    setError(null);
    setLoading(true);
    fetchHealthSummary((method, params) => connection.request(method, params))
      .then((summary) => {
        setHealth(summary);
        if (!summary) {
          setError(t("system.overview.unavailable"));
        }
      })
      .catch((err: unknown) => setError(String(err).slice(0, 200)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (connection.status === "connected") {
      load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the load reads live state only
  }, [connection.status]);

  const version = connection.serverVersion;

  return (
    <div className="system-section-body" data-testid="system-overview">
      <div className="system-kv">
        <span className="system-kv__label">{t("system.overview.version")}</span>
        <span className="system-kv__value" data-testid="overview-version">
          {version ?? "—"}
        </span>
      </div>
      {error ? (
        <p className="system-error" role="alert">
          {error}
        </p>
      ) : null}
      {!health && !error ? <p className="system-muted">{t("system.loading")}</p> : null}
      {health ? (
        <>
          <div className="system-kv">
            <span className="system-kv__label">{t("system.overview.sessions")}</span>
            <span className="system-kv__value" data-testid="overview-sessions">
              {String(health.sessionCount)}
            </span>
          </div>
          <h3 className="system-group-title">{t("system.overview.channels")}</h3>
          <ul className="system-list" data-testid="overview-channels">
            {health.channels.length === 0 ? (
              <li className="system-muted">{t("system.overview.noChannels")}</li>
            ) : (
              health.channels.map((channel) => (
                <li key={channel.id} className="system-list__row">
                  <span>{channel.label}</span>
                  <span className="system-kv__value">{channel.state}</span>
                </li>
              ))
            )}
          </ul>
          <h3 className="system-group-title">{t("system.overview.agents")}</h3>
          <ul className="system-list" data-testid="overview-agents">
            {health.agents.map((agent) => (
              <li key={agent.agentId} className="system-list__row">
                <span>
                  {agent.name ?? agent.agentId}
                  {agent.isDefault ? ` · ${t("home.defaultMark")}` : ""}
                </span>
                <span className="system-kv__value">
                  {t("system.overview.sessionCount", { count: String(agent.sessionCount) })}
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="btn" data-testid="overview-refresh" disabled={loading} onClick={load}>
            {t("system.refresh")}
          </button>
        </>
      ) : null}
    </div>
  );
}

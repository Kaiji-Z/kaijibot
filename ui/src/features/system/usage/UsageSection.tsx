import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import { fetchUsageDashboard, type UsageDashboard } from "../../../rpc/system-data.ts";

// 系统 › 用量 (T5.2): the old usage dashboard — four summary cards (cost / tokens / messages /
// tool calls), the daily cost bar chart, the model breakdown table and the provider quota
// windows with warn/danger fills. usage.cost {days:30} + sessions.usage {limit:50} +
// usage.status, loaded in parallel; failures count into a partial-data note.

function formatCost(value: number): string {
  return `$${value.toFixed(2)}`;
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return millions >= 10 ? `${millions.toFixed(0)}M` : `${millions.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    const thousands = value / 1_000;
    return thousands >= 100 ? `${thousands.toFixed(0)}K` : `${thousands.toFixed(1)}K`;
  }
  return String(value);
}

export function UsageSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [data, setData] = useState<UsageDashboard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    setError(null);
    fetchUsageDashboard(request)
      .then((next) => {
        setData(next);
        if (next.failed > 0) {
          setError(t("usage.partial", { n: String(next.failed) }));
        }
      })
      .catch((cause: unknown) => setError(String(cause).slice(0, 200)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    load();
  }, [connected, request]);

  const totals = data?.cost?.totals ?? {};
  const aggregates = data?.sessions?.aggregates ?? {};
  const daily = data?.cost?.daily ?? [];
  const byModel = [...(aggregates.byModel ?? [])].toSorted(
    (a, b) => (b.totals?.totalCost ?? 0) - (a.totals?.totalCost ?? 0),
  );
  const maxDaily = Math.max(...daily.map((entry) => entry.totalCost), 0.01);
  // Nothing spent yet (a fresh install): one sentence where four cards of zero, an empty chart
  // and two empty tables stood (2027-01-01, the 系统 page review). A provider's quota windows
  // are worth seeing either way.
  const hasUsage =
    (totals.totalCost ?? 0) > 0 ||
    (totals.totalTokens ?? 0) > 0 ||
    (aggregates.messages?.total ?? 0) > 0 ||
    (aggregates.tools?.totalCalls ?? 0) > 0 ||
    daily.length > 0 ||
    byModel.length > 0;
  const providerWindows = data?.providerStatus?.providers ?? [];

  const renderProviders = () =>
    providerWindows.length > 0 ? (
      <div className="usage-section__block" data-testid="usage-providers">
        <span className="usage-block__title">{t("usage.providerQuota")}</span>
        {providerWindows.map((provider) => (
          <div key={provider.provider} className="usage-provider">
            <span className="usage-provider__name">
              {provider.displayName ?? provider.provider}
            </span>
            {(provider.windows ?? []).length === 0 ? (
              <span className="system-empty">{t("usage.noQuotaWindows")}</span>
            ) : (
              (provider.windows ?? []).map((window) => (
                <div key={window.label} className="usage-window">
                  <span className="usage-window__label">{window.label}</span>
                  <span className="usage-window__pct">{Math.round(window.usedPercent)}%</span>
                  <span className="usage-window__bar">
                    <span
                      className={`usage-window__fill${window.usedPercent >= 90 ? " is-danger" : window.usedPercent >= 70 ? " is-warn" : ""}`}
                      style={{ width: `${Math.min(window.usedPercent, 100)}%` }}
                    />
                  </span>
                </div>
              ))
            )}
          </div>
        ))}
      </div>
    ) : null;

  return (
    <div className="usage-section" data-testid="system-usage">
      <div className="usage-section__toolbar">
        <button
          type="button"
          className="btn"
          data-testid="usage-refresh"
          disabled={!connected || loading}
          onClick={load}
        >
          {t("action.refresh")}
        </button>
        {data?.cost?.updatedAt ? (
          <span className="usage-section__updated mono">
            {t("usage.updated", { time: new Date(data.cost.updatedAt).toLocaleTimeString() })}
          </span>
        ) : null}
      </div>
      {error && !loading ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
      {loading && !data ? <p className="system-empty">{t("action.loading")}</p> : null}

      {data && !hasUsage ? (
        <>
          <p className="system-empty" data-testid="usage-empty">
            {t("usage.empty", { n: String(data.cost?.days ?? 30) })}
          </p>
          {renderProviders()}
        </>
      ) : null}

      {data && hasUsage ? (
        <>
          <div className="usage-section__cards">
            <div className="usage-card" data-testid="usage-card-cost">
              <span className="usage-card__title">{t("usage.totalCost")}</span>
              <span className="usage-card__value">{formatCost(totals.totalCost ?? 0)}</span>
              <span className="usage-card__sub">
                {t("usage.periodDays", { n: String(data.cost?.days ?? 30) })}
              </span>
            </div>
            <div className="usage-card" data-testid="usage-card-tokens">
              <span className="usage-card__title">{t("usage.totalTokens")}</span>
              <span className="usage-card__value">{formatTokens(totals.totalTokens ?? 0)}</span>
              <span className="usage-card__sub">{t("usage.tokensSub")}</span>
            </div>
            <div className="usage-card" data-testid="usage-card-messages">
              <span className="usage-card__title">{t("usage.messages")}</span>
              <span className="usage-card__value">
                {formatTokens(aggregates.messages?.total ?? 0)}
              </span>
              <span className="usage-card__sub">
                {t("usage.messagesSub", {
                  user: String(aggregates.messages?.user ?? 0),
                  assistant: String(aggregates.messages?.assistant ?? 0),
                })}
              </span>
            </div>
            <div className="usage-card" data-testid="usage-card-tools">
              <span className="usage-card__title">{t("usage.toolCalls")}</span>
              <span className="usage-card__value">
                {formatTokens(aggregates.tools?.totalCalls ?? 0)}
              </span>
              <span className="usage-card__sub">
                {t("usage.toolsSub", { n: String(aggregates.tools?.uniqueTools ?? 0) })}
              </span>
            </div>
          </div>

          <div className="usage-section__block" data-testid="usage-daily">
            <span className="usage-block__title">{t("usage.dailyTrend")}</span>
            {daily.length === 0 ? (
              <p className="system-empty">{t("usage.noDaily")}</p>
            ) : (
              <div className="usage-daily">
                {daily.map((entry) => (
                  <div
                    key={entry.date}
                    className="usage-daily__bar-wrap"
                    title={`${entry.date}: ${formatCost(entry.totalCost)} · ${formatTokens(entry.totalTokens)}`}
                  >
                    <div
                      className="usage-daily__bar"
                      style={{ height: `${Math.max(3, (entry.totalCost / maxDaily) * 100)}%` }}
                    />
                    <span className="usage-daily__label">{entry.date.slice(5)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="usage-section__block" data-testid="usage-models">
            <span className="usage-block__title">{t("usage.modelBreakdown")}</span>
            {byModel.length === 0 ? (
              <p className="system-empty">{t("usage.noModels")}</p>
            ) : (
              <table className="usage-models">
                <thead>
                  <tr>
                    <th>{t("usage.colModel")}</th>
                    <th>{t("usage.colProvider")}</th>
                    <th className="num">{t("usage.colRequests")}</th>
                    <th className="num">{t("usage.colTokens")}</th>
                    <th className="num">{t("usage.colCost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {byModel.map((model) => (
                    <tr
                      key={`${model.provider ?? ""}/${model.model ?? ""}`}
                      data-testid="usage-model-row"
                    >
                      <td>{model.model ?? "unknown"}</td>
                      <td>{model.provider ?? "—"}</td>
                      <td className="num">{formatTokens(model.count ?? 0)}</td>
                      <td className="num">{formatTokens(model.totals?.totalTokens ?? 0)}</td>
                      <td className="num">{formatCost(model.totals?.totalCost ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {renderProviders()}
        </>
      ) : null}
    </div>
  );
}

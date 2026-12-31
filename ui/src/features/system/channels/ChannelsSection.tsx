import { useEffect, useState } from "react";
import { appRouter } from "../../../app/router.ts";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchChannelsStatus,
  logoutChannel,
  type ChannelAccountSnapshot,
  type ChannelsStatus,
} from "../../../rpc/system-data.ts";

// 系统 › 渠道 (T5.6, new surface — the old UI never had it): channels.status with the probe
// switch, one card per channel (configured dot + account rows with in/out timestamps), and
// 登出 per channel behind a confirm (channels.logout — the server rejects unsupported ones
// and the error line shows its message verbatim).

function accountLine(at: number | null | undefined, t: (key: string) => string): string {
  if (typeof at !== "number") {
    return "—";
  }
  return t("channels.lastActivity").replace("{time}", new Date(at).toLocaleString());
}

function AccountRow({
  account,
  t,
}: {
  account: ChannelAccountSnapshot;
  t: (key: string) => string;
}) {
  return (
    <div className="ops-row" data-testid="channels-account-row">
      <span className="ops-row__name">
        {typeof account.accountId === "string" ? account.accountId : "?"}
      </span>
      <span className={`ops-dot ${account.enabled === false ? "ops-dot--off" : "ops-dot--on"}`} />
      <span className="ops-row__meta">{accountLine(account.lastInboundAt, t)}</span>
    </div>
  );
}

export function ChannelsSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [status, setStatus] = useState<ChannelsStatus | null>(null);
  const [probe, setProbe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const load = (withProbe: boolean) => {
    setLoading(true);
    setError(null);
    fetchChannelsStatus(request, withProbe)
      .then(setStatus)
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (connected) {
      load(false);
    }
  }, [connected, request]);

  const logout = (channelId: string) => {
    setConfirming(null);
    setError(null);
    logoutChannel(request, channelId)
      .then((res) => {
        // `res.ok === false` is a refusal: the logout did NOT happen, so no success line and
        // no reload next to the error (the old path printed both; review finding).
        if (!res.ok) {
          setError(res.detail ?? t("channels.logoutFailed"));
          return;
        }
        setResult(t("channels.logoutDone", { channel: channelId }));
        load(probe);
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  return (
    <div className="ops-section" data-testid="system-channels">
      <div className="ops-toolbar">
        <label className="cfg-field--check">
          <input
            type="checkbox"
            checked={probe}
            data-testid="channels-probe"
            onChange={(event) => setProbe(event.target.checked)}
          />
          <span>{t("channels.probe")}</span>
        </label>
        <Button
          size="sm"
          data-testid="channels-refresh"
          onClick={() => load(probe)}
          disabled={loading}
        >
          {t("system.refresh")}
        </Button>
      </div>

      {error ? (
        <p className="ops-error" data-testid="channels-error">
          {error}
        </p>
      ) : null}
      {result ? <p className="ops-result">{result}</p> : null}

      {status && status.channelOrder.length === 0 ? (
        <p className="ops-empty ops-empty--with-action" data-testid="channels-empty">
          {t("channels.empty")}{" "}
          <Button
            data-testid="channels-setup"
            onClick={() => appRouter.navigate("system", { section: "wizard" })}
          >
            {t("channels.setup")}
          </Button>
        </p>
      ) : null}

      <div className="ops-list">
        {status?.channelOrder.map((channelId) => {
          const accounts = status.channelAccounts[channelId]?.accounts ?? [];
          const label = status.channelLabels[channelId] ?? channelId;
          return (
            <div key={channelId} className="ops-card" data-testid={`channels-card-${channelId}`}>
              <div className="ops-card__head">
                <span className="ops-card__title">
                  {label}
                  <span
                    className={`ops-dot ${status.channels[channelId]?.configured ? "ops-dot--on" : "ops-dot--off"}`}
                    aria-hidden
                  />
                </span>
                {confirming === channelId ? (
                  <span className="ops-confirm">
                    {t("channels.logoutConfirm", { channel: label })}
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid={`channels-logout-yes-${channelId}`}
                      onClick={() => logout(channelId)}
                    >
                      {t("ops.confirmYes")}
                    </Button>
                    <Button size="sm" onClick={() => setConfirming(null)}>
                      {t("ops.confirmNo")}
                    </Button>
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid={`channels-logout-${channelId}`}
                    onClick={() => setConfirming(channelId)}
                  >
                    {t("channels.logout")}
                  </Button>
                )}
              </div>
              {accounts.length === 0 ? (
                <p className="ops-empty">{t("channels.noAccounts")}</p>
              ) : (
                accounts.map((account, index) => <AccountRow key={index} account={account} t={t} />)
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

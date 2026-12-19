import { useI18n } from "../i18n/index.ts";
import { connectionLabelKey } from "./connection-label.ts";
import { useGatewayConnection } from "./useGatewayConnection.ts";

// The connection word of the page header. The app shell places it; it also renders on its own,
// which is how the connection is verified against a gateway (kit scripts read the data attributes).

export function ConnectionStatusBadge() {
  const connection = useGatewayConnection();
  const { t } = useI18n();
  const label = t(connectionLabelKey(connection));
  const canRetry = connection.status === "reconnecting" || connection.status === "auth-failed";

  return (
    <header
      className="flex items-center gap-3 border-b border-border px-4 py-2 text-sm"
      data-connection-status={connection.status}
    >
      <span data-testid="connection-label">{label}</span>
      {connection.status === "connected" && connection.serverVersion ? (
        <span data-testid="connection-version" className="opacity-70">
          v{connection.serverVersion}
        </span>
      ) : null}
      {connection.status === "reconnecting" && connection.nextRetryMs !== null ? (
        <span data-testid="connection-retry-in" className="opacity-70">
          {t("connection.retryIn", { seconds: String(Math.round(connection.nextRetryMs / 1000)) })}
        </span>
      ) : null}
      {canRetry ? (
        <button type="button" onClick={connection.retryNow} className="badge-retry">
          {t("action.retry")}
        </button>
      ) : null}
    </header>
  );
}

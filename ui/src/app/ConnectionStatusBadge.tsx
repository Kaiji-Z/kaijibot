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
    <header className="connection-status" data-connection-status={connection.status}>
      {/* The class names are a stylesheet contract (「The header's words on a narrow bar」 in
          styles/index.css, pinned by topbar-layout.test.ts): the word never wraps, and the
          detail after it gives way before the word does. */}
      <span data-testid="connection-label" className="connection-status__label">
        {label}
      </span>
      {connection.status === "connected" && connection.serverVersion ? (
        <span
          data-testid="connection-version"
          className="connection-status__detail connection-status__version opacity-70"
        >
          v{connection.serverVersion}
        </span>
      ) : null}
      {connection.status === "reconnecting" && connection.nextRetryMs !== null ? (
        <span
          data-testid="connection-retry-in"
          className="connection-status__detail connection-status__countdown opacity-70"
        >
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

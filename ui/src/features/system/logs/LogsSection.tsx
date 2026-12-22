import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import { fetchLogTail } from "../../../rpc/logs.ts";

// 系统 › 日志 (§5.9): the gateway log tail, verbatim. `logs.tail` is new UI surface (the old
// app never called it). Refresh re-reads the newest lines; no live streaming in this card.

const TAIL_LIMIT = 200;

export function LogsSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = () => {
    setError(null);
    setLoading(true);
    fetchLogTail((method, params) => connection.request(method, params), TAIL_LIMIT)
      .then((tail) => setLines(tail.lines))
      .catch((err: unknown) => setError(String(err).slice(0, 200)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (connection.status === "connected") {
      load();
    }
  }, [connection.status]);

  return (
    <div className="system-section-body" data-testid="system-logs">
      {error ? (
        <p className="system-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="system-row-actions">
        <button
          type="button"
          className="btn"
          data-testid="logs-refresh"
          disabled={loading}
          onClick={load}
        >
          {t("system.refresh")}
        </button>
        <span className="system-muted" data-testid="logs-count">
          {t("system.logs.lineCount", { count: String(lines.length) })}
        </span>
      </div>
      <pre className="system-logs" data-testid="logs-lines">
        {/* Nothing is known until the first pull lands: 「no lines」 is a finding, not a placeholder. */}
        {lines.length === 0
          ? loading
            ? t("system.loading")
            : t("system.logs.empty")
          : lines.join("\n")}
      </pre>
    </div>
  );
}

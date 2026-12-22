import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import { fetchConfigFormSnapshot } from "../../../rpc/config.ts";
import { patchConfig } from "../../../rpc/config.ts";

// 系统 › 插件 (T5.6, new surface — the `plugins` CLI's list/enable/disable as a UI): the
// configured plugins come from config.get's `plugins.entries`; 启用/停用 is the same
// read-modify-write the CLI does (config.patch under the baseHash), each behind a confirm.

type PluginRow = {
  id: string;
  enabled: boolean | undefined;
  configKeys: number;
};

export function PluginsSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [rows, setRows] = useState<PluginRow[]>([]);
  const [hash, setHash] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState<{ id: string; enable: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const load = () => {
    setLoading(true);
    setError(null);
    fetchConfigFormSnapshot(request)
      .then((snapshot) => {
        setHash(snapshot.hash);
        const plugins = snapshot.config.plugins as Record<string, unknown> | undefined;
        const entries = (plugins?.entries ?? {}) as Record<string, unknown>;
        const next: PluginRow[] = Object.entries(entries)
          .map(([id, raw]) => {
            const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
            return {
              id,
              enabled: typeof record.enabled === "boolean" ? record.enabled : undefined,
              configKeys: Object.keys(record).length,
            };
          })
          .toSorted((a, b) => a.id.localeCompare(b.id));
        setRows(next);
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (connected) {
      load();
    }
  }, [connected, request]);

  const toggle = (id: string, enable: boolean) => {
    setConfirming(null);
    setError(null);
    const current = rows.find((row) => row.id === id);
    const body =
      current?.enabled === undefined && !enable
        ? { plugins: { entries: { [id]: { enabled: false } } } }
        : { plugins: { entries: { [id]: { enabled: enable } } } };
    if (!hash) {
      setError(t("config.form.noHash"));
      return;
    }
    patchConfig(request, { raw: body as Record<string, unknown>, baseHash: hash })
      .then(() => {
        setResult(t("plugins.done", { id, state: t(enable ? "plugins.on" : "plugins.off") }));
        load();
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  return (
    <div className="ops-section" data-testid="system-plugins">
      <div className="ops-toolbar">
        <Button size="sm" data-testid="plugins-refresh" onClick={load} disabled={loading}>
          {t("system.refresh")}
        </Button>
        <span className="ops-row__meta">{t("plugins.note")}</span>
      </div>

      {error ? (
        <p className="ops-error" data-testid="plugins-error">
          {error}
        </p>
      ) : null}
      {result ? <p className="ops-result">{result}</p> : null}

      {rows.length === 0 && !loading && !error ? (
        <p className="ops-empty" data-testid="plugins-empty">
          {t("plugins.empty")}
        </p>
      ) : null}

      <div className="ops-list">
        {rows.map((row) => (
          <div key={row.id} className="ops-card" data-testid={`plugins-card-${row.id}`}>
            <div className="ops-card__head">
              <span className="ops-card__title">
                <span
                  className={`ops-dot ${row.enabled === false ? "ops-dot--off" : "ops-dot--on"}`}
                  aria-hidden
                />
                {row.id}
              </span>
              {confirming?.id === row.id ? (
                <span className="ops-confirm">
                  {t(confirming.enable ? "plugins.enableConfirm" : "plugins.disableConfirm", {
                    id: row.id,
                  })}
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid={`plugins-yes-${row.id}`}
                    onClick={() => toggle(row.id, confirming.enable)}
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
                  variant={row.enabled === false ? "primary" : "danger"}
                  data-testid={`plugins-toggle-${row.id}`}
                  onClick={() => setConfirming({ id: row.id, enable: row.enabled === false })}
                >
                  {row.enabled === false ? t("plugins.enable") : t("plugins.disable")}
                </Button>
              )}
            </div>
            <p className="ops-row__meta">
              {t("plugins.state", {
                state: t(row.enabled === false ? "plugins.off" : "plugins.on"),
              })}{" "}
              · {t("plugins.configKeys", { count: String(row.configKeys) })}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

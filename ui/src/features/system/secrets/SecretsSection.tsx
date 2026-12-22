import { useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  reloadSecrets,
  resolveSecrets,
  type SecretsResolveView,
} from "../../../rpc/system-data.ts";

// 系统 › 密钥 (T5.6, new surface): secrets.resolve run per command + target ids — the UI
// shows ONLY which paths are set (assignment paths), inactive refs and diagnostics; the
// resolved VALUES are never requested into the render. 重新加载 (secrets.reload) sits behind
// a confirm and reports the warning count.

export function SecretsSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const request = connection.request;
  const [commandName, setCommandName] = useState("gateway");
  const [targets, setTargets] = useState("");
  const [view, setView] = useState<SecretsResolveView | null>(null);
  const [confirming, setConfirming] = useState<"resolve" | "reload" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const parseTargets = (): string[] =>
    targets
      .split(/[,\s]+/)
      .map((entry) => entry.trim())
      .filter(Boolean);

  const runResolve = () => {
    setConfirming(null);
    setBusy(true);
    setError(null);
    resolveSecrets(request, commandName.trim(), parseTargets())
      .then((next) => {
        setView(next);
        setResult(null);
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setBusy(false));
  };

  const runReload = () => {
    setConfirming(null);
    setBusy(true);
    setError(null);
    reloadSecrets(request)
      .then((warnings) => setResult(t("secrets.reloaded", { warnings: String(warnings) })))
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="ops-section" data-testid="system-secrets">
      {error ? (
        <p className="ops-error" data-testid="secrets-error">
          {error}
        </p>
      ) : null}
      {result ? <p className="ops-result">{result}</p> : null}

      <div className="ops-card" data-testid="secrets-resolve-card">
        <p className="ops-card__title">{t("secrets.resolveTitle")}</p>
        <p className="ops-row__meta">{t("secrets.note")}</p>
        <div className="ops-form">
          <label className="cfg-field">
            <span className="cfg-field__label">{t("secrets.command")}</span>
            <input
              value={commandName}
              data-testid="secrets-command"
              onChange={(event) => setCommandName(event.target.value)}
            />
          </label>
          <label className="cfg-field">
            <span className="cfg-field__label">{t("secrets.targets")}</span>
            <input
              value={targets}
              placeholder={t("secrets.targetsPlaceholder")}
              data-testid="secrets-targets"
              onChange={(event) => setTargets(event.target.value)}
            />
            <span className="cfg-help">{t("secrets.targetsHelp")}</span>
          </label>
        </div>
        {confirming === "resolve" ? (
          <span className="ops-confirm" data-testid="secrets-resolve-confirm">
            {t("secrets.resolveConfirm")}
            <Button
              size="sm"
              variant="danger"
              data-testid="secrets-resolve-yes"
              disabled={busy || !commandName.trim() || parseTargets().length === 0}
              onClick={runResolve}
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
            variant="primary"
            data-testid="secrets-resolve"
            disabled={!commandName.trim() || parseTargets().length === 0}
            onClick={() => setConfirming("resolve")}
          >
            {t("secrets.run")}
          </Button>
        )}

        {view ? (
          <div className="ops-card" data-testid="secrets-result">
            <p className="ops-card__title">{t("secrets.resultTitle")}</p>
            <p className="ops-row__meta">
              {t("secrets.setCount", { count: String(view.setPaths.length) })}
            </p>
            {view.setPaths.length > 0 ? (
              <ul className="ops-list">
                {view.setPaths.map((path) => (
                  <li key={path} className="ops-row">
                    <span className={`ops-dot ops-dot--on`} aria-hidden />
                    <code className="ops-code">{path}</code>
                  </li>
                ))}
              </ul>
            ) : null}
            {view.inactiveRefPaths.length > 0 ? (
              <>
                <p className="ops-card__title">{t("secrets.inactiveTitle")}</p>
                <ul className="ops-list">
                  {view.inactiveRefPaths.map((path) => (
                    <li key={path} className="ops-row">
                      <span className="ops-dot ops-dot--off" aria-hidden />
                      <code className="ops-code">{path}</code>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            {view.diagnostics.length > 0 ? (
              <>
                <p className="ops-card__title">{t("secrets.diagnosticsTitle")}</p>
                <pre className="ops-json">{view.diagnostics.join("\n")}</pre>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="ops-card" data-testid="secrets-reload-card">
        <div className="ops-card__head">
          <span className="ops-card__title">{t("secrets.reloadTitle")}</span>
          {confirming === "reload" ? (
            <span className="ops-confirm">
              {t("secrets.reloadConfirm")}
              <Button
                size="sm"
                variant="danger"
                data-testid="secrets-reload-yes"
                onClick={runReload}
                disabled={busy}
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
              data-testid="secrets-reload"
              onClick={() => setConfirming("reload")}
            >
              {t("secrets.reload")}
            </Button>
          )}
        </div>
        <p className="ops-row__meta">{t("secrets.reloadNote")}</p>
      </div>
    </div>
  );
}

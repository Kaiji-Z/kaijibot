import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import { fetchConfigFormSnapshot, runGatewayUpdate } from "../../../rpc/config.ts";
import { FilePath } from "../FilePath.tsx";

// 系统 › 更新 (T5.5, the old settings update block): the running version, the 检查更新 button
// (update.run — the gateway builds, installs and hands off to its own restart), the result
// line and the restart hint. The old UI ran the same RPC with a sessionKey; here the run is
// sessionless (the gateway restarts itself and the UI reconnects).

export function UpdateSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [version, setVersion] = useState<string | null>(null);
  const [configPath, setConfigPath] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    if (!connected) {
      return;
    }
    fetch("/api/status")
      .then((res) => res.json() as Promise<{ version?: string }>)
      .then((data) => setVersion(data.version ?? null))
      .catch(() => undefined);
    fetchConfigFormSnapshot(request)
      .then((snapshot) => setConfigPath(snapshot.path ?? null))
      .catch(() => undefined);
  }, [connected, request]);

  const run = () => {
    setRunning(true);
    setError(null);
    setResult(null);
    runGatewayUpdate(request, {})
      .then((res) => {
        const record = res as { ok?: boolean; result?: { status?: string; reason?: string } };
        if (record && record.ok === false) {
          setError(
            `${record.result?.status ?? "error"}: ${record.result?.reason ?? t("update.failed")}`,
          );
        } else {
          setResult(t("update.started"));
        }
      })
      .catch((cause: unknown) =>
        setError(
          String(cause)
            .replace(/^Error:\s*/, "")
            .slice(0, 300),
        ),
      )
      .finally(() => setRunning(false));
  };

  return (
    <div className="update-section" data-testid="system-update">
      <div className="update-card">
        <p className="update-card__version">
          {t("update.version")}: <strong>{version ?? "—"}</strong>
        </p>
        {configPath ? <FilePath path={configPath} labelKey="update.file" /> : null}
        <p className="update-card__note">{t("update.note")}</p>
        {error ? (
          <p className="update-card__error" data-testid="update-error">
            {error}
          </p>
        ) : null}
        {result ? <p className="update-card__result">{result}</p> : null}
        {confirming ? (
          // One tap must not restart the whole gateway (review finding): two taps, the second
          // confirms — the same pattern as the security save and the step-bar stop.
          <span className="ops-confirm" data-testid="update-confirm">
            {t("update.confirm")}
            <Button
              size="sm"
              variant="danger"
              data-testid="update-run"
              onClick={run}
              disabled={running}
            >
              {t("ops.confirmYes")}
            </Button>
            <Button size="sm" onClick={() => setConfirming(false)}>
              {t("ops.confirmNo")}
            </Button>
          </span>
        ) : (
          <Button
            variant="primary"
            data-testid="update-run"
            onClick={() => setConfirming(true)}
            disabled={running || !connected}
          >
            {running ? t("update.running") : t("update.run")}
          </Button>
        )}
      </div>
    </div>
  );
}

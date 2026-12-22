import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchExecApprovals,
  setExecApprovals,
  type ExecApprovalsSnapshot,
} from "../../../rpc/system-data.ts";

// 系统 › 安全 (T5.6, new surface): the global exec-approval policy file
// (exec.approvals.get → defaults.security/ask/askFallback/autoAllowSkills; 保存 behind a
// confirm → exec.approvals.set {file, baseHash}, guarded like the config form). Per-node
// policies (exec.approvals.node.get/set) stay on the node cards' 展开面板 in 节点.

const SECURITY_OPTIONS = ["deny", "allowlist", "full"] as const;
const ASK_OPTIONS = ["off", "on-miss", "always"] as const;

export function SecuritySection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [snapshot, setSnapshot] = useState<ExecApprovalsSnapshot | null>(null);
  const [security, setSecurity] = useState("full");
  const [ask, setAsk] = useState("off");
  const [askFallback, setAskFallback] = useState("full");
  const [autoAllowSkills, setAutoAllowSkills] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const load = () => {
    setError(null);
    fetchExecApprovals(request)
      .then((next) => {
        setSnapshot(next);
        setSecurity(next.file.defaults?.security ?? "full");
        setAsk(next.file.defaults?.ask ?? "off");
        setAskFallback(next.file.defaults?.askFallback ?? "full");
        setAutoAllowSkills(next.file.defaults?.autoAllowSkills === true);
        setDirty(false);
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  useEffect(() => {
    if (connected) {
      load();
    }
  }, [connected, request]);

  const save = () => {
    setConfirming(false);
    setSaving(true);
    setError(null);
    setExecApprovals(
      request,
      {
        defaults: { security, ask, askFallback, autoAllowSkills },
        agents: snapshot?.file.agents ?? {},
      },
      snapshot?.hash,
    )
      .then((next) => {
        setSnapshot(next);
        setDirty(false);
        setResult(t("security.saved"));
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="ops-section" data-testid="system-security">
      {error ? (
        <p className="ops-error" data-testid="security-error">
          {error}
        </p>
      ) : null}
      {result ? <p className="ops-result">{result}</p> : null}

      <div className="ops-card" data-testid="security-card">
        <p className="ops-card__title">{t("security.title")}</p>
        {snapshot?.path ? <p className="ops-row__meta">{snapshot.path}</p> : null}
        <div className="ops-form">
          <label className="cfg-field">
            <span className="cfg-field__label">{t("security.execSecurity")}</span>
            <select
              value={security}
              data-testid="security-select"
              onChange={(event) => {
                setSecurity(event.target.value);
                setDirty(true);
              }}
            >
              {SECURITY_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {t(`security.opt.${option}`)}
                </option>
              ))}
            </select>
            <span className="cfg-help">{t("security.execSecurityHelp")}</span>
          </label>
          <label className="cfg-field">
            <span className="cfg-field__label">{t("security.ask")}</span>
            <select
              value={ask}
              data-testid="security-ask-select"
              onChange={(event) => {
                setAsk(event.target.value);
                setDirty(true);
              }}
            >
              {ASK_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {t(`security.askOpt.${option}`)}
                </option>
              ))}
            </select>
            <span className="cfg-help">{t("security.askHelp")}</span>
          </label>
          <label className="cfg-field">
            <span className="cfg-field__label">{t("security.askFallback")}</span>
            <select
              value={askFallback}
              data-testid="security-fallback-select"
              onChange={(event) => {
                setAskFallback(event.target.value);
                setDirty(true);
              }}
            >
              {SECURITY_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {t(`security.opt.${option}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="cfg-field cfg-field--check">
            <input
              type="checkbox"
              checked={autoAllowSkills}
              data-testid="security-auto-skills"
              onChange={(event) => {
                setAutoAllowSkills(event.target.checked);
                setDirty(true);
              }}
            />
            <span>{t("security.autoAllowSkills")}</span>
          </label>
        </div>
        <div className="ops-toolbar">
          <span className="ops-dirty">
            {dirty ? t("config.form.dirty") : t("config.form.clean")}
          </span>
          {confirming ? (
            <span className="ops-confirm" data-testid="security-confirm">
              {t("security.saveConfirm")}
              <Button
                size="sm"
                variant="danger"
                data-testid="security-save-yes"
                onClick={save}
                disabled={saving}
              >
                {t("ops.confirmYes")}
              </Button>
              <Button size="sm" onClick={() => setConfirming(false)}>
                {t("ops.confirmNo")}
              </Button>
            </span>
          ) : (
            <Button
              size="sm"
              variant="primary"
              data-testid="security-save"
              disabled={!dirty || saving}
              onClick={() => setConfirming(true)}
            >
              {t("ops.save")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

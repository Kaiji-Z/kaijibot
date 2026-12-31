import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import { fetchConfigSnapshot } from "../../../rpc/config.ts";
import {
  fetchExecApprovals,
  setExecApprovals,
  type ExecApprovalsSnapshot,
} from "../../../rpc/system-data.ts";
import { FilePath } from "../FilePath.tsx";
import {
  effectiveValuesOf,
  execPolicyValuesOf,
  modeOf,
  MODE_PRESETS,
  PICKABLE_MODES,
  requestedExecPolicyOf,
  type PickableMode,
  type RequestedExecPolicy,
} from "./permission-mode.ts";

// 系统 › 安全 (T5.6, new surface): the global exec-approval policy file
// (exec.approvals.get → defaults.security/ask/askFallback/autoAllowSkills; 保存 behind a
// confirm → exec.approvals.set {file, baseHash}, guarded like the config form). Per-node
// policies (exec.approvals.node.get/set) stay on the node cards' 展开面板 on 节点.
//
// P1 (.goal/SPEC-needs-you-activity.md §3 阶段一): on top sit the two command-permission modes —
// 完全访问 and 请求批准, two presets over the existing keys (permission-mode.ts). Picking one
// asks for the confirm right away and writes through the same exec.approvals.set; the four
// selects move under the 高级 fold. A file that matches neither preset reads as 自定义 and is
// left alone, and a kaijibot.json stricter than the written mode is explained under the cards.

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
  /** kaijibot.json's tools.exec; undefined until config.get answers (then the note stays out). */
  const [requested, setRequested] = useState<RequestedExecPolicy | undefined>(undefined);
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
    fetchConfigSnapshot(request)
      .then((next) => {
        // The snapshot's `resolved` is typed optional; an answered config always carries it.
        const resolved = next.resolved;
        setRequested(resolved ? requestedExecPolicyOf(resolved) : {});
      })
      .catch(() => setRequested(undefined));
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

  // A pick applies the preset and asks right away: on a phone a tapped card that only waits
  // for a Save button reads as done when it is not.
  const pickMode = (mode: PickableMode) => {
    const preset = MODE_PRESETS[mode];
    if (preset.ask !== undefined) {
      setAsk(preset.ask);
    }
    if (preset.askFallback !== undefined) {
      setAskFallback(preset.askFallback);
    }
    setDirty(true);
    setResult(null);
    setConfirming(true);
  };

  // The cards follow the form, so an edit under 高级 reads as 自定义 before it is saved.
  const formMode = modeOf({ security, ask, askFallback });
  const savedValues = snapshot ? execPolicyValuesOf(snapshot.file.defaults ?? {}) : undefined;
  const savedMode = savedValues ? modeOf(savedValues) : undefined;
  // The stricter of the policy file and kaijibot.json; shown only when it lands on another mode
  // than the file reads as. It may land on none — then the note lists the three values.
  const effectiveValues = savedValues ? effectiveValuesOf(savedValues, requested) : undefined;
  const stricterValues =
    effectiveValues && savedMode !== undefined && modeOf(effectiveValues) !== savedMode
      ? effectiveValues
      : undefined;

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
        {snapshot?.path ? <FilePath path={snapshot.path} labelKey="security.file" /> : null}
        <fieldset className="ops-modes" data-testid="security-modes">
          <legend className="ops-modes__legend">{t("security.mode.label")}</legend>
          {PICKABLE_MODES.map((mode) => (
            <label
              key={mode}
              className={`ops-mode${formMode === mode ? " is-selected" : ""}`}
              data-testid={`security-mode-card-${mode}`}
            >
              <input
                type="radio"
                name="security-mode"
                value={mode}
                data-testid={`security-mode-${mode}`}
                checked={formMode === mode}
                onChange={() => pickMode(mode)}
              />
              <span className="ops-mode__name">{t(`security.mode.${mode}`)}</span>
              <span className="ops-mode__desc">{t(`security.mode.${mode}Desc`)}</span>
              <span className="ops-mode__when">{t(`security.mode.${mode}When`)}</span>
            </label>
          ))}
        </fieldset>
        {formMode === "custom" ? (
          <p className="ops-mode-custom" data-testid="security-mode-custom">
            {t("security.mode.customLine")}
          </p>
        ) : null}
        {stricterValues ? (
          <p className="ops-mode-note" data-testid="security-mode-note">
            {modeOf(stricterValues) === "custom"
              ? t("security.modeStricterCustom", {
                  security: t(`security.opt.${stricterValues.security}`),
                  ask: t(`security.askOpt.${stricterValues.ask}`),
                  fallback: t(`security.opt.${stricterValues.askFallback}`),
                })
              : t("security.modeStricter", {
                  mode: t(`security.mode.${modeOf(stricterValues)}`),
                })}
          </p>
        ) : null}
        <details className="ops-advanced" data-testid="security-advanced">
          <summary>{t("security.advanced")}</summary>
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
        </details>
        <div className="ops-toolbar">
          <span className="ops-dirty">
            {dirty ? t("config.form.dirty") : t("config.form.clean")}
          </span>
          {confirming ? (
            <span className="ops-confirm" data-testid="security-confirm">
              {formMode === "custom"
                ? t("security.saveConfirm")
                : t("security.modeConfirm", { mode: t(`security.mode.${formMode}`) })}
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

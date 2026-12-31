import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchTtsProviders,
  fetchTtsStatus,
  fetchVoiceWake,
  setTtsEnabled,
  setTtsProvider,
  setVoiceWake,
  type TtsProviderEntry,
  type TtsStatus,
} from "../../../rpc/system-data.ts";
import { FilePath } from "../FilePath.tsx";

// 系统 › 语音 (T5.6, new surface): the TTS strip (enabled + prefs path) with the master toggle
// (confirm → tts.enable/disable), the provider picker (tts.providers; save behind a confirm →
// tts.setProvider), per-provider configured dots, and the voicewake trigger editor
// (voicewake.get/set — add/remove chips, save behind a confirm).

export function VoiceSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [status, setStatus] = useState<TtsStatus | null>(null);
  const [providers, setProviders] = useState<TtsProviderEntry[]>([]);
  const [active, setActive] = useState("");
  const [picked, setPicked] = useState("");
  const [triggers, setTriggers] = useState<string[]>([]);
  const [newTrigger, setNewTrigger] = useState("");
  const [dirty, setDirty] = useState(false);
  const [confirming, setConfirming] = useState<"toggle" | "provider" | "wake" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 220);

  const load = () => {
    setError(null);
    Promise.all([fetchTtsStatus(request), fetchTtsProviders(request), fetchVoiceWake(request)])
      .then(([nextStatus, providerList, wakeTriggers]) => {
        setStatus(nextStatus);
        setProviders(providerList.providers);
        setActive(providerList.active);
        setPicked(providerList.active);
        setTriggers(wakeTriggers);
        setDirty(false);
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  useEffect(() => {
    if (connected) {
      load();
    }
  }, [connected, request]);

  const run = (action: () => Promise<void>, doneMessage: string) => {
    setConfirming(null);
    setError(null);
    action()
      .then(() => {
        setResult(doneMessage);
        load();
      })
      .catch((cause: unknown) => setError(shortError(cause)));
  };

  const addTrigger = () => {
    const value = newTrigger.trim();
    if (!value || triggers.includes(value)) {
      return;
    }
    setTriggers([...triggers, value]);
    setNewTrigger("");
    setDirty(true);
  };

  const removeTrigger = (value: string) => {
    setTriggers(triggers.filter((entry) => entry !== value));
    setDirty(true);
  };

  return (
    <div className="ops-section" data-testid="system-voice">
      {error ? (
        <p className="ops-error" data-testid="voice-error">
          {error}
        </p>
      ) : null}
      {result ? <p className="ops-result">{result}</p> : null}

      {status ? (
        <div className="ops-card" data-testid="voice-tts-card">
          <div className="ops-card__head">
            <span className="ops-card__title">
              {t("voice.tts")}
              <span
                className={`ops-dot ${status.enabled ? "ops-dot--on" : "ops-dot--off"}`}
                aria-hidden
              />
            </span>
            {confirming === "toggle" ? (
              <span className="ops-confirm">
                {t(status.enabled ? "voice.disableConfirm" : "voice.enableConfirm")}
                <Button
                  size="sm"
                  variant="danger"
                  data-testid="voice-toggle-yes"
                  onClick={() =>
                    run(
                      () => setTtsEnabled(request, !status.enabled),
                      t(status.enabled ? "voice.disabled" : "voice.enabled"),
                    )
                  }
                >
                  {t("ops.confirmYes")}
                </Button>
                <Button size="sm" onClick={() => setConfirming(null)}>
                  {t("ops.confirmNo")}
                </Button>
              </span>
            ) : (
              <Button size="sm" data-testid="voice-toggle" onClick={() => setConfirming("toggle")}>
                {status.enabled ? t("voice.disable") : t("voice.enable")}
              </Button>
            )}
          </div>
          {status.prefsPath ? <FilePath path={status.prefsPath} labelKey="voice.file" /> : null}
        </div>
      ) : null}

      <div className="ops-card" data-testid="voice-providers">
        <p className="ops-card__title">{t("voice.providers")}</p>
        <div className="ops-row">
          <select
            value={picked}
            data-testid="voice-provider-select"
            onChange={(event) => setPicked(event.target.value)}
          >
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
                {provider.configured ? "" : ` (${t("voice.notConfigured")})`}
              </option>
            ))}
          </select>
          {confirming === "provider" ? (
            <span className="ops-confirm">
              {t("voice.providerConfirm", { provider: picked })}
              <Button
                size="sm"
                variant="danger"
                data-testid="voice-provider-yes"
                onClick={() =>
                  run(
                    () => setTtsProvider(request, picked),
                    t("voice.providerDone", { provider: picked }),
                  )
                }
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
              data-testid="voice-provider-save"
              disabled={picked === active || providers.length === 0}
              onClick={() => setConfirming("provider")}
            >
              {t("ops.save")}
            </Button>
          )}
        </div>
        <ul className="ops-list">
          {providers.map((provider) => (
            <li key={provider.id} className="ops-row" data-testid={`voice-provider-${provider.id}`}>
              <span
                className={`ops-dot ${provider.configured ? "ops-dot--on" : "ops-dot--off"}`}
                aria-hidden
              />
              <span className="ops-row__name">{provider.name}</span>
              <span className="ops-row__meta">
                {t("voice.modelsVoices", {
                  models: String(provider.models.length),
                  voices: String(provider.voices.length),
                })}
                {provider.id === active ? ` · ${t("voice.active")}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="ops-card" data-testid="voice-wake">
        <p className="ops-card__title">{t("voice.wakeTitle")}</p>
        <div className="ops-chips">
          {triggers.map((trigger) => (
            <span key={trigger} className="ops-chip">
              {trigger}
              <button
                type="button"
                aria-label={`${t("ops.remove")} ${trigger}`}
                data-testid={`voice-wake-remove-${trigger}`}
                onClick={() => removeTrigger(trigger)}
              >
                <X size={12} aria-hidden />
              </button>
            </span>
          ))}
        </div>
        <div className="ops-row">
          <input
            value={newTrigger}
            placeholder={t("voice.wakePlaceholder")}
            data-testid="voice-wake-input"
            onChange={(event) => setNewTrigger(event.target.value)}
          />
          <Button size="sm" data-testid="voice-wake-add" onClick={addTrigger}>
            {t("ops.add")}
          </Button>
          {confirming === "wake" ? (
            <span className="ops-confirm">
              {t("voice.wakeConfirm")}
              <Button
                size="sm"
                variant="danger"
                data-testid="voice-wake-yes"
                onClick={() =>
                  run(async () => {
                    await setVoiceWake(request, triggers);
                  }, t("voice.wakeDone"))
                }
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
              data-testid="voice-wake-save"
              disabled={!dirty}
              onClick={() => setConfirming("wake")}
            >
              {t("ops.save")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

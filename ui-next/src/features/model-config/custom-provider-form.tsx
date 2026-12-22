import { useState } from "react";
import { Button } from "../../components/Button.tsx";
import { useI18n } from "../../i18n/index.ts";

// The custom-provider escape hatch, the same shape as every model-config field on this page:
// name → provider id (slugified), protocol (the config's ModelApi values), Base URL, first
// model id (+ optional context window), optional API key. Saves through the shared
// read-modify-write config patch — the form owns the whole entry it writes.

const PROTOCOLS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
  "ollama",
  "openai-codex-responses",
  "github-copilot",
  "bedrock-converse-stream",
  "azure-openai-responses",
] as const;

export type CustomProviderDraft = {
  name: string;
  protocol: string;
  baseUrl: string;
  modelId: string;
  contextWindow: string;
  apiKey: string;
};

const EMPTY: CustomProviderDraft = {
  name: "",
  protocol: "openai-completions",
  baseUrl: "",
  modelId: "",
  contextWindow: "",
  apiKey: "",
};

export function CustomProviderForm({
  busy,
  onCancel,
  onCreate,
}: {
  busy: boolean;
  onCancel: () => void;
  onCreate: (
    name: string,
    entry: {
      baseUrl: string;
      api?: string;
      models: Array<{ id: string; name: string; reasoning: boolean; contextWindow: number }>;
      apiKey?: string | null;
    },
  ) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(EMPTY);

  const patch = (next: Partial<CustomProviderDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  const submit = () => {
    const windowValue = Number.parseInt(draft.contextWindow.trim(), 10);
    onCreate(draft.name, {
      baseUrl: draft.baseUrl.trim(),
      api: draft.protocol,
      models: [
        {
          id: draft.modelId.trim(),
          name: draft.modelId.trim(),
          reasoning: false,
          contextWindow: windowValue > 0 ? windowValue : 128000,
        },
      ],
      ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
    });
    setDraft(EMPTY);
  };

  const ready = draft.name.trim() && draft.baseUrl.trim() && draft.modelId.trim();

  return (
    <div className="models-mgr__form" data-testid="models-custom-form">
      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.customName")}</span>
        <input
          type="text"
          value={draft.name}
          placeholder={t("models.customNamePh")}
          data-testid="models-custom-name"
          onChange={(event) => patch({ name: event.target.value })}
        />
        <span className="cfg-help">{t("models.customNameHint")}</span>
      </label>
      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.protocol")}</span>
        <select
          value={draft.protocol}
          data-testid="models-custom-protocol"
          onChange={(event) => patch({ protocol: event.target.value })}
        >
          {PROTOCOLS.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.baseUrl")}</span>
        <input
          type="text"
          value={draft.baseUrl}
          placeholder="https://…"
          data-testid="models-custom-baseurl"
          onChange={(event) => patch({ baseUrl: event.target.value })}
        />
      </label>
      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.modelId")}</span>
        <input
          type="text"
          value={draft.modelId}
          data-testid="models-custom-model"
          onChange={(event) => patch({ modelId: event.target.value })}
        />
      </label>
      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.contextWindow")}</span>
        <input
          type="text"
          inputMode="numeric"
          value={draft.contextWindow}
          placeholder={t("models.contextWindowHint")}
          data-testid="models-custom-window"
          onChange={(event) => patch({ contextWindow: event.target.value })}
        />
      </label>
      <label className="cfg-field">
        <span className="cfg-field__label">{t("models.apiKey")}</span>
        <input
          type="password"
          value={draft.apiKey}
          placeholder={t("models.keyPlaceholder")}
          data-testid="models-custom-key"
          onChange={(event) => patch({ apiKey: event.target.value })}
        />
      </label>
      <div className="models-mgr__form-actions">
        <Button
          size="sm"
          variant="primary"
          data-testid="models-custom-create"
          disabled={busy || !ready}
          onClick={submit}
        >
          {t("models.customCreate")}
        </Button>
        <Button size="sm" data-testid="models-custom-cancel" onClick={onCancel}>
          {t("action.cancel")}
        </Button>
      </div>
    </div>
  );
}

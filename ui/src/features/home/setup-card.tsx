import { Button } from "../../components/Button.tsx";
import { useI18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/agents.ts";
import { fetchConfigSnapshot, type ConfigSnapshot } from "../../rpc/config.ts";

// T5.8 first-run card (spec §5.4): 首页在没有配置模型时显示「先把 KaijiBot 设置好」→ the
// setup wizard. "No model configured" = neither agents.defaults.model.primary nor any
// agents.list[].model.primary (agents.list is an ARRAY in config) carries a value. The card
// hides itself the moment a model shows up (the wizard's finalize writes config).

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Whether a model is set, in either shape the config carries: the object with `primary`, or
 *  the bare string — what the model page writes when there are no fallbacks
 *  (src/config/model-input.ts takes both). The card used to know the object only, so it stayed
 *  on the home page for good after a default was picked on 系统 › 模型 (review 2026-12-23). */
function modelIsSet(model: unknown): boolean {
  if (typeof model === "string") {
    return model.trim().length > 0;
  }
  const primary = asRecord(model).primary;
  return typeof primary === "string" && primary.trim().length > 0;
}

export function modelConfiguredOf(snapshot: ConfigSnapshot): boolean {
  const agents = asRecord(snapshot.resolved?.agents);
  const defaults = asRecord(agents.defaults);
  if (modelIsSet(defaults.model)) {
    return true;
  }
  const list = Array.isArray(agents.list) ? agents.list : [];
  return list.some((entry) => modelIsSet(asRecord(entry).model));
}

export async function fetchModelConfigured(request: GatewayRequest): Promise<boolean> {
  return modelConfiguredOf(await fetchConfigSnapshot(request));
}

export function SetupCard({ onLaunch }: { onLaunch: () => void }) {
  const { t } = useI18n();
  return (
    <div className="setup-card" data-testid="home-setup-card">
      <p className="setup-card__title">{t("home.setupCardTitle")}</p>
      <p className="setup-card__body">{t("home.setupCardBody")}</p>
      <Button variant="primary" data-testid="setup-card-open" onClick={onLaunch}>
        {t("home.setupCardAction")}
      </Button>
    </div>
  );
}

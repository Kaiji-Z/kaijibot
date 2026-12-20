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

export function modelConfiguredOf(snapshot: ConfigSnapshot): boolean {
  const agents = asRecord(snapshot.resolved?.agents);
  const defaults = asRecord(agents.defaults);
  const model = asRecord(defaults.model);
  if (typeof model.primary === "string" && model.primary.trim()) {
    return true;
  }
  const list = Array.isArray(agents.list) ? agents.list : [];
  for (const entry of list) {
    const entryModel = asRecord(asRecord(entry).model);
    if (typeof entryModel.primary === "string" && entryModel.primary.trim()) {
      return true;
    }
  }
  return false;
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

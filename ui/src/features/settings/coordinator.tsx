import { useState } from "react";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import { useI18n } from "../../i18n/index.ts";
import { setOrchestrator } from "../../rpc/coordination.ts";
import { useStores } from "../../state/stores-context.tsx";

// 设置 › 总管 (spec §7.6): pick which bot is the coordinator. `null` clears the pointer and
// the default bot resumes the role; the choice lands through coordination.changed everywhere.

export function CoordinatorSection() {
  const { t } = useI18n();
  const stores = useStores();
  const connection = useGatewayConnection();
  const bots = stores.bots();
  const coordination = stores.coordination();
  const resolved = coordination.coordinatorAgentId ?? bots.defaultBotId;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = (agentId: string | null) => {
    if (agentId === resolved || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    setOrchestrator(connection.request, agentId)
      .catch((cause: unknown) => setError(String(cause).slice(0, 200)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="settings-section" id="settings-coordinator" data-testid="settings-coordinator">
      <h2 className="settings-section__title">{t("settings.coordinator")}</h2>
      <p className="settings-section__desc">{t("settings.coordinatorDesc")}</p>
      <div className="settings-coordinator__choices">
        {bots.bots.map((bot) => (
          <label key={bot.id} className="room-form__choice">
            <input
              type="radio"
              name="coordinator"
              checked={resolved === bot.id}
              onChange={() => choose(bot.id)}
              disabled={busy}
              data-testid={`coordinator-${bot.id}`}
            />
            <span>
              {bot.name || bot.id}
              {bot.id === bots.defaultBotId ? (
                <span className="settings-coordinator__default">
                  {" "}
                  {t("settings.coordinatorDefaultBot")}
                </span>
              ) : null}
            </span>
          </label>
        ))}
      </div>
      {coordination.coordinatorAgentId ? (
        <button
          type="button"
          className="btn"
          data-testid="coordinator-clear"
          disabled={busy}
          onClick={() => choose(null)}
        >
          {t("settings.coordinatorClear")}
        </button>
      ) : null}
      {error ? (
        <p className="composer__error" role="alert">
          {t("settings.coordinatorFailed", { error })}
        </p>
      ) : null}
    </div>
  );
}

import { ConnectionStatusBadge } from "../../app/ConnectionStatusBadge.tsx";
import { appRouter } from "../../app/router.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import type { BotState, Room } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { InfoPanel } from "../bot/info-panel/InfoPanel.tsx";
import { deriveBotEntries, type BotEntry } from "../home/HomePage.tsx";

// The 对话 tab's details column (spec §14.3): what it shows follows what the middle column has
// open — nothing (the overview), one bot's conversation, or one room.

export function OverviewInspector() {
  const { t } = useI18n();
  const stores = useStores();
  const bots = stores.bots();
  const attention = stores.attention((state) => state.items);
  const rooms = stores.coordination((state) => state.rooms);
  const entries = deriveBotEntries(
    { bots: bots.bots, rows: bots.rows, runs: bots.runs, attention },
    Date.now(),
  );
  const inState = (state: BotState) => entries.filter((entry) => entry.status.state === state);
  const defaultBot = bots.bots.find((entry) => entry.isDefault);
  return (
    <div className="inspector" data-testid="inspector-overview">
      <h2 className="inspector__title">{t("insp.gateway")}</h2>
      <dl className="inspector__rows">
        <div className="inspector__row">
          <dt>{t("insp.connection")}</dt>
          <dd>
            <ConnectionStatusBadge />
          </dd>
        </div>
        <div className="inspector__row">
          <dt>{t("info.model")}</dt>
          <dd className="inspector__mono">
            {defaultBot?.model?.primary ?? t("info.modelDefault")}
          </dd>
        </div>
      </dl>
      <h3 className="inspector__subtitle">{t("nav.home")}</h3>
      <ul className="inspector__list">
        <li>
          <span>{t("insp.bots", { count: String(entries.length) })}</span>
          <span className="inspector__muted" data-testid="inspector-bot-counts">
            {t("home.filterWorking")} {inState("working").length} · {t("home.filterWaiting")}{" "}
            {inState("waiting").length}
            {inState("error").length > 0
              ? ` · ${t("bot.state.error")} ${inState("error").length}`
              : ""}
          </span>
        </li>
        <li>
          <span>{t("nav.rooms")}</span>
          <span>{rooms.length}</span>
        </li>
        <li>
          <span>{t("nav.inbox")}</span>
          <span>{attention.filter((entry) => entry.status === "open").length}</span>
        </li>
      </ul>
    </div>
  );
}

/** A bot's details in the shell's column: the same InfoPanel the page shows as a sheet. */
export function BotInspector({ botId, sessionKey }: { botId: string; sessionKey: string }) {
  const stores = useStores();
  const bots = stores.bots();
  const bot = bots.bots.find((entry) => entry.id === botId);
  const runs = Object.values(bots.runs).filter((entry) => entry.sessionKey === sessionKey);
  return (
    <div className="inspector" data-testid="inspector-bot">
      <InfoPanel
        botId={botId}
        sessionKey={sessionKey}
        bot={bot ? { id: bot.id, name: bot.name, model: bot.model?.primary } : undefined}
        runs={runs}
      />
    </div>
  );
}

export function RoomInspector({ room }: { room: Room }) {
  const { t } = useI18n();
  const stores = useStores();
  const bots = stores.bots();
  const attention = stores.attention((state) => state.items);
  const entries = deriveBotEntries(
    { bots: bots.bots, rows: bots.rows, runs: bots.runs, attention },
    Date.now(),
  );
  const byId = new Map<string, BotEntry>(entries.map((entry) => [entry.bot.id, entry]));
  const members = room.memberAgentIds.map((id) => ({
    id,
    entry: byId.get(id) ?? null,
  }));
  return (
    <div className="inspector" data-testid="inspector-room">
      <h2 className="inspector__title">{room.name}</h2>
      <h3 className="inspector__subtitle">{t("room.members")}</h3>
      <ul className="inspector__list inspector__members">
        {members.map(({ id, entry }) => {
          const name = entry?.bot.name ?? id;
          const status = entry?.status;
          const active = status?.state === "working" || status?.state === "waiting";
          return (
            <li key={id}>
              <a
                className="inspector__member"
                href={`${appRouter.location.dir}bot?id=${encodeURIComponent(id)}`}
                data-testid={`inspector-member-${id}`}
                onClick={(event) => {
                  event.preventDefault();
                  appRouter.navigate("bot", { id });
                }}
              >
                <span className="conv-row__avatar" aria-hidden>
                  {entry?.bot.emoji ?? name.slice(0, 1).toUpperCase()}
                </span>
                <span className="inspector__member-body">
                  <span className="inspector__member-name">
                    <span className="conv-row__name-text">{name}</span>
                    {room.defaultAgentId === id ? (
                      <span className="conv-row__mark">{t("room.isDefault")}</span>
                    ) : null}
                  </span>
                  <span className="inspector__muted">
                    {status
                      ? `${t(`bot.state.${status.state}`)}${
                          active
                            ? ` · ${formatDuration(Math.max(0, Date.now() - status.since), t)}`
                            : ""
                        }`
                      : ""}
                  </span>
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      <p className="inspector__note">{t("insp.roomManage")}</p>
    </div>
  );
}

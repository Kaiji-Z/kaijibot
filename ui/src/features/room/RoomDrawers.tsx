import { useMemo, useState } from "react";
import { navigate } from "../../app/router.ts";
import { Sheet } from "../../components/Sheet.tsx";
import type { RunView, Room } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/agents.ts";
import { createRoom, deleteRoom, patchRoom } from "../../rpc/coordination.ts";

// The room sheets (spec §5.7): the new-room drawer (name, ≥2 members, default bot), rename,
// the members drawer (status, 移出, 设为默认, the §7.7 note) and the dissolve confirm (the
// room record goes; the member sessions stay unless the box is checked).

export function NewRoomDrawer({
  open,
  onOpenChange,
  request,
  botChoices,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  request: GatewayRequest;
  botChoices: Array<{ id: string; name: string }>;
  onCreated: (room: Room) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [defaultBot, setDefaultBot] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim().length > 0 && members.length >= 2;
  const effectiveDefault = defaultBot && members.includes(defaultBot) ? defaultBot : members[0];

  const create = async () => {
    if (!ready) {
      return;
    }
    setError(null);
    try {
      const room = await createRoom(request, {
        name: name.trim(),
        memberAgentIds: members,
        ...(effectiveDefault ? { defaultAgentId: effectiveDefault } : {}),
      });
      setName("");
      setMembers([]);
      setDefaultBot(null);
      onCreated(room);
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("room.new")}
      description={t("room.membersHint")}
      footer={
        <>
          {error ? (
            <p className="composer__error" role="alert" data-testid="room-create-error">
              {t("room.sendFailed", { error })}
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn--primary"
            disabled={!ready}
            data-testid="room-create"
            onClick={() => void create()}
          >
            {t("room.create")}
          </button>
        </>
      }
    >
      <div className="room-form">
        <label className="room-form__field">
          <span>{t("room.nameLabel")}</span>
          <input
            className="question-card__input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("room.namePlaceholder")}
            data-testid="room-name-input"
          />
        </label>
        <div className="room-form__field">
          <span>{t("room.members")}</span>
          <div className="room-form__choices" data-testid="room-member-choices">
            {botChoices.map((bot) => (
              <label key={bot.id} className="room-form__choice">
                <input
                  type="checkbox"
                  checked={members.includes(bot.id)}
                  onChange={(event) =>
                    setMembers((current) =>
                      event.target.checked
                        ? [...current, bot.id]
                        : current.filter((id) => id !== bot.id),
                    )
                  }
                  data-testid={`room-member-${bot.id}`}
                />
                <span>{bot.name}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="room-form__field">
          <span>{t("room.defaultBot")}</span>
          <div className="room-form__choices">
            {members.map((id) => (
              <label key={id} className="room-form__choice">
                <input
                  type="radio"
                  name="room-default-bot"
                  checked={effectiveDefault === id}
                  onChange={() => setDefaultBot(id)}
                />
                <span>{botChoices.find((bot) => bot.id === id)?.name ?? id}</span>
              </label>
            ))}
          </div>
        </div>
      </div>
    </Sheet>
  );
}

export function RenameSheet({
  open,
  onOpenChange,
  room,
  request,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  room: Room;
  request: GatewayRequest;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(room.name);
  const [error, setError] = useState<string | null>(null);
  const ready = name.trim().length > 0 && name.trim() !== room.name;
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("room.rename")}
      footer={
        <button
          type="button"
          className="btn btn--primary"
          disabled={!ready}
          data-testid="room-rename-save"
          onClick={() => {
            setError(null);
            patchRoom(request, { roomId: room.id, name: name.trim() })
              .then(() => onOpenChange(false))
              .catch((cause: unknown) => setError(String(cause).slice(0, 200)));
          }}
        >
          {t("room.save")}
        </button>
      }
    >
      <div className="room-form">
        <label className="room-form__field">
          <span>{t("room.nameLabel")}</span>
          <input
            className="question-card__input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            data-testid="room-rename-input"
          />
        </label>
        {error ? (
          <p className="composer__error" role="alert">
            {t("room.sendFailed", { error })}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

export function MembersDrawer({
  open,
  onOpenChange,
  room,
  nameOf,
  request,
  runs,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  room: Room;
  nameOf: (id: string) => string;
  request: GatewayRequest;
  runs: RunView[];
}) {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  // Removal is the drawer's one irreversible-feeling action (the gateway keeps the session,
  // but the bot leaves the room at once): two taps, the second confirms (matches the step
  // bar's stop pattern).
  const [armedRemove, setArmedRemove] = useState<string | null>(null);
  const runningByBot = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const run of runs) {
      const botId = run.sessionKey ? (/^agent:([^:]+):/.exec(run.sessionKey)?.[1] ?? "") : "";
      if (botId && run.state === "running") {
        map.set(botId, true);
      }
    }
    return map;
  }, [runs]);

  const patch = (params: { removeAgentIds?: string[]; defaultAgentId?: string }) => {
    setError(null);
    patchRoom(request, { roomId: room.id, ...params })
      .then(() => undefined)
      .catch((cause: unknown) => setError(String(cause).slice(0, 200)));
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("room.members")}
      description={t("room.membersHint")}
      footer={
        <div className="room-coordination-card">
          <p>{t("room.coordinationCard")}</p>
          <a
            href="system?section=coordination"
            data-testid="room-coordination-open"
            onClick={(event) => {
              // Intercepted so the SPA navigates instead of reloading the page.
              event.preventDefault();
              navigate("system", { section: "coordination" });
            }}
          >
            {t("room.coordinationOpen")} →
          </a>
          {error ? (
            <p className="composer__error" role="alert">
              {t("room.sendFailed", { error })}
            </p>
          ) : null}
        </div>
      }
    >
      <div className="room-members" data-testid="room-members">
        {room.memberAgentIds.map((id) => (
          <div key={id} className="room-members__row" data-testid={`room-member-row-${id}`}>
            <span aria-hidden className="room-card__avatar">
              {(nameOf(id) || id).slice(0, 1).toUpperCase()}
            </span>
            <span className="room-members__name">{nameOf(id)}</span>
            <span className="room-members__state">
              {runningByBot.get(id) ? t("bot.state.working") : t("bot.state.idle")}
            </span>
            {room.defaultAgentId === id ? (
              <span className="room-members__default">{t("room.isDefault")}</span>
            ) : (
              <button
                type="button"
                className="btn"
                data-testid={`room-set-default-${id}`}
                onClick={() => patch({ defaultAgentId: id })}
              >
                {t("room.setDefault")}
              </button>
            )}
            {room.memberAgentIds.length > 2 ? (
              armedRemove === id ? (
                <span className="room-members__confirm">
                  <button
                    type="button"
                    className="btn btn--danger"
                    data-testid={`room-remove-confirm-${id}`}
                    onClick={() => {
                      setArmedRemove(null);
                      patch({ removeAgentIds: [id] });
                    }}
                  >
                    {t("room.removeConfirm", { name: nameOf(id) })}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-testid={`room-remove-cancel-${id}`}
                    onClick={() => setArmedRemove(null)}
                  >
                    {t("action.cancel")}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn--danger"
                  data-testid={`room-remove-${id}`}
                  onClick={() => setArmedRemove(id)}
                >
                  {t("room.remove")}
                </button>
              )
            ) : null}
          </div>
        ))}
      </div>
    </Sheet>
  );
}

export function DissolveSheet({
  open,
  onOpenChange,
  room,
  request,
  onDissolved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  room: Room;
  request: GatewayRequest;
  onDissolved: () => void;
}) {
  const { t } = useI18n();
  const [alsoSessions, setAlsoSessions] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("room.dissolve")}
      description={t("room.dissolveConfirm", { name: room.name })}
      footer={
        <>
          {error ? (
            <p className="composer__error" role="alert">
              {t("room.sendFailed", { error })}
            </p>
          ) : null}
          <button
            type="button"
            className="btn btn--danger"
            data-testid="room-dissolve-confirm"
            onClick={() => {
              setError(null);
              deleteRoom(request, {
                roomId: room.id,
                deleteSessions: alsoSessions,
              })
                .then(() => {
                  onOpenChange(false);
                  onDissolved();
                })
                .catch((cause: unknown) => setError(String(cause).slice(0, 200)));
            }}
          >
            {t("room.dissolve")}
          </button>
        </>
      }
    >
      <label className="room-form__choice">
        <input
          type="checkbox"
          checked={alsoSessions}
          onChange={(event) => setAlsoSessions(event.target.checked)}
          data-testid="room-dissolve-sessions"
        />
        <span>{t("room.dissolveAlso")}</span>
      </label>
    </Sheet>
  );
}

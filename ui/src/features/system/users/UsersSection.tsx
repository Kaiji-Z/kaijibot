import { useEffect, useState } from "react";
import { getGatewayConnection } from "../../../app/gateway-connection.ts";
import { clearStoredUiUser, userInitialOf } from "../../../domain/ui-user.ts";
import { useI18n } from "../../../i18n/index.ts";
import { useStores } from "../../../state/stores-context.tsx";
import { chooseUiUser, usersFromListPayload } from "../../../state/uiUserStore.ts";
import { AddUserForm } from "../../users/AddUserForm.tsx";

// 系统 › 用户 (2027-01-01, the 系统 page review, the operator's pick): who uses this KaijiBot.
// The entrance and the top bar menu list, add and switch; the acts they leave out — rename and
// remove — live here. The page says in so many words what a name owns and what everyone shares
// (the first version isolates the profile and the main conversation, nothing else), and the
// default name is never offered a removal. Until this page, both acts were console-only
// (`ui.users.rename` / `ui.users.remove`), and the operator renamed their own name by command.

/** The gateway's limit on a name (src/gateway/ui-users.ts, MAX_USER_NAME_LENGTH). */
const MAX_USER_NAME_LENGTH = 40;

const errorText = (cause: unknown): string =>
  (cause instanceof Error ? cause.message : String(cause)).slice(0, 200);

export function UsersSection() {
  const { t } = useI18n();
  const stores = useStores();
  const state = stores.uiUser();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const request = (method: string, params?: Record<string, unknown>) =>
    getGatewayConnection().request(method, params);

  /** The registry as a `ui.users.*` reply names it; the name in use follows its own entry. */
  const applyRegistry = (payload: unknown) => {
    const users = usersFromListPayload(payload);
    const current = stores.uiUser.getState().current;
    const nextCurrent = current
      ? (users.find((user) => user.id === current.id) ?? current)
      : current;
    stores.uiUser.setState({ users, current: nextCurrent, loaded: true, error: null });
  };

  const refresh = async () => {
    setError(null);
    try {
      applyRegistry(await request("ui.users.list", {}));
    } catch (cause) {
      stores.uiUser.setState({ loaded: true });
      setError(t("system.users.listFailed", { error: errorText(cause) }));
    }
  };

  // A visit reads the registry once; it changes from here and from the menu, both of which
  // update the same store.
  useEffect(() => {
    if (state.current) {
      void refresh();
    }
  }, []);

  const rename = async () => {
    const name = renaming?.name.trim();
    if (!renaming || !name || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      applyRegistry(await request("ui.users.rename", { id: renaming.id, name }));
      setRenaming(null);
    } catch (cause) {
      setError(t("system.users.actionFailed", { error: errorText(cause) }));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      applyRegistry(await request("ui.users.remove", { id }));
      setConfirming(null);
      if (id === state.current?.id) {
        // The name in use is gone: the pick is forgotten and the connection is made again as
        // nobody, so the entrance asks (the registry would refuse the old name).
        clearStoredUiUser();
        stores.uiUser.setState((current) => ({ rev: current.rev + 1 }));
        getGatewayConnection().retryNow();
      }
    } catch (cause) {
      setError(t("system.users.actionFailed", { error: errorText(cause) }));
    } finally {
      setBusy(false);
    }
  };

  if (state.unsupported) {
    // With the gateway's multi-user switch off there is no registry to show.
    return (
      <div className="users-section" data-testid="system-users">
        <p className="system-empty" data-testid="system-users-off">
          {t("system.users.off")}
        </p>
      </div>
    );
  }
  if (!state.current) {
    return <p className="system-empty">{t("action.loading")}</p>;
  }

  return (
    <div className="users-section" data-testid="system-users">
      <p className="users-section__scope" data-testid="system-users-scope">
        {t("system.users.scope")}
      </p>
      <div className="users-section__toolbar">
        <button
          type="button"
          className="btn"
          data-testid="system-users-refresh"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {t("action.refresh")}
        </button>
      </div>
      {error ? (
        <p className="composer__error" role="alert" data-testid="system-users-error">
          {error}{" "}
          <button
            type="button"
            className="btn"
            data-testid="system-users-retry"
            disabled={busy}
            onClick={() => void refresh()}
          >
            {t("system.users.retry")}
          </button>
        </p>
      ) : null}
      <ul className="users-list">
        {state.users.map((user) => {
          const inUse = user.id === state.current?.id;
          const isRenaming = renaming?.id === user.id;
          return (
            <li
              key={user.id}
              className="users-row"
              data-testid={`system-users-${user.id}`}
              data-in-use={inUse ? "true" : undefined}
            >
              <span className="users-row__avatar" aria-hidden>
                {userInitialOf(user.name)}
              </span>
              {isRenaming ? (
                <form
                  className="users-rename"
                  data-testid="system-users-rename-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void rename();
                  }}
                >
                  <input
                    className="users-rename__name"
                    data-testid="system-users-rename-name"
                    aria-label={t("system.users.newName")}
                    value={renaming.name}
                    maxLength={MAX_USER_NAME_LENGTH}
                    onChange={(event) => setRenaming({ id: user.id, name: event.target.value })}
                  />
                  <button
                    type="submit"
                    className="btn"
                    data-testid="system-users-rename-save"
                    disabled={busy || !renaming.name.trim()}
                  >
                    {t("system.users.save")}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-testid="system-users-rename-cancel"
                    onClick={() => setRenaming(null)}
                  >
                    {t("system.users.cancel")}
                  </button>
                </form>
              ) : (
                <>
                  <span className="users-row__name">{user.name}</span>
                  {inUse ? (
                    <span className="users-row__badge">{t("system.users.inUse")}</span>
                  ) : null}
                  {user.legacy ? (
                    <span className="users-row__badge">{t("system.users.default")}</span>
                  ) : null}
                </>
              )}
              {isRenaming ? null : (
                <span className="users-row__actions">
                  {!inUse ? (
                    <button
                      type="button"
                      className="btn"
                      data-testid={`system-users-use-${user.id}`}
                      disabled={busy}
                      onClick={() =>
                        chooseUiUser(stores.uiUser, user.id, () =>
                          getGatewayConnection().retryNow(),
                        )
                      }
                    >
                      {t("system.users.use")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn"
                    data-testid={`system-users-rename-${user.id}`}
                    disabled={busy}
                    onClick={() => {
                      setConfirming(null);
                      setRenaming({ id: user.id, name: user.name });
                    }}
                  >
                    {t("system.users.rename")}
                  </button>
                  {!user.legacy ? (
                    <button
                      type="button"
                      className="btn btn--danger"
                      data-testid={`system-users-remove-${user.id}`}
                      disabled={busy}
                      onClick={() => {
                        setRenaming(null);
                        setConfirming(user.id);
                      }}
                    >
                      {t("system.users.remove")}
                    </button>
                  ) : null}
                </span>
              )}
              {confirming === user.id ? (
                <div className="users-row__confirm" data-testid="system-users-confirm" role="alert">
                  <p>
                    {t("system.users.removeConfirm", { name: user.name })}{" "}
                    {t("system.users.removeStays")}
                  </p>
                  <button
                    type="button"
                    className="btn btn--danger"
                    data-testid="system-users-confirm-remove"
                    disabled={busy}
                    onClick={() => void remove(user.id)}
                  >
                    {t("system.users.remove")}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-testid="system-users-confirm-cancel"
                    onClick={() => setConfirming(null)}
                  >
                    {t("system.users.cancel")}
                  </button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <AddUserForm testIdPrefix="system-users" />
    </div>
  );
}

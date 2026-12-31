import { useState } from "react";
import { getGatewayConnection } from "../../app/gateway-connection.ts";
import { userInitialOf } from "../../domain/ui-user.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { chooseUiUser } from "../../state/uiUserStore.ts";
import { AddUserForm } from "./AddUserForm.tsx";

// U3 (.goal/SPEC-needs-you-activity.md §3): the first screen when more than one name is in the
// registry — who is using? The pick is remembered and becomes the connection's user; 「添加用户名」
// adds another name and goes on as it. The shell draws nothing behind this screen.

export function UserEntrance() {
  const { t } = useI18n();
  const stores = useStores();
  const state = stores.uiUser();
  const [adding, setAdding] = useState(false);
  const currentId = state.current?.id ?? null;
  return (
    <main className="user-gate" data-testid="user-entrance">
      <div className="user-gate__card">
        <h1 className="user-gate__title">{t("user.gateTitle")}</h1>
        <p className="user-gate__lead">{t("user.gateLead")}</p>
        <ul className="user-gate__list">
          {state.users.map((user) => {
            const current = user.id === currentId;
            return (
              <li key={user.id}>
                <button
                  type="button"
                  className={`user-gate__option${current ? " is-current" : ""}`}
                  data-testid={`user-option-${user.id}`}
                  aria-current={current ? "true" : undefined}
                  onClick={() =>
                    chooseUiUser(stores.uiUser, user.id, () => getGatewayConnection().retryNow())
                  }
                >
                  <span className="user-gate__avatar" aria-hidden>
                    {userInitialOf(user.name)}
                  </span>
                  <span className="user-gate__name">{user.name}</span>
                  {current ? <span className="user-gate__badge">{t("user.current")}</span> : null}
                </button>
              </li>
            );
          })}
        </ul>
        {adding ? (
          <AddUserForm testIdPrefix="user" onDone={() => setAdding(false)} />
        ) : (
          <button
            type="button"
            className="btn user-gate__add"
            data-testid="user-add-open"
            onClick={() => setAdding(true)}
          >
            {t("user.add")}
          </button>
        )}
      </div>
    </main>
  );
}

import { useEffect, useRef, useState } from "react";
import { userInitialOf } from "../domain/ui-user.ts";
import { AddUserForm } from "../features/users/AddUserForm.tsx";
import { useI18n } from "../i18n/index.ts";
import { useStores } from "../state/stores-context.tsx";
import { chooseUiUser } from "../state/uiUserStore.ts";
import { getGatewayConnection } from "./gateway-connection.ts";

// U3 (.goal/SPEC-needs-you-activity.md §3): the topbar's user menu — who is using, and a tap to
// switch (or add a name). Shown while the gateway runs multi-user, with one name too: the menu
// is where the first other name is added, and the entrance only asks once there are two (until
// 2026-12-31 it stood behind "more than one name", and a fresh install could add none). With
// the switch off (no user in the hello) the bar carries nothing, as before.

export function UserMenu() {
  const { t } = useI18n();
  const stores = useStores();
  const state = stores.uiUser();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) {
      return;
    }
    const onDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
        setAdding(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setAdding(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const current = state.current;
  if (!current) {
    return null;
  }
  const close = () => {
    setOpen(false);
    setAdding(false);
  };
  return (
    <span className="app-topbar__user" ref={wrapRef}>
      <button
        type="button"
        className="app-topbar__user-button"
        data-testid="user-menu"
        aria-label={t("user.menuLabel", { name: current.name })}
        aria-haspopup="menu"
        aria-expanded={open}
        title={current.name}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="app-topbar__user-avatar" aria-hidden>
          {userInitialOf(current.name)}
        </span>
        <span className="app-topbar__user-name">{current.name}</span>
      </button>
      {open ? (
        <span
          className="app-topbar__user-menu"
          role="menu"
          aria-label={t("user.menu")}
          data-testid="user-menu-list"
        >
          {state.users.map((user) => {
            const active = user.id === current.id;
            return (
              <button
                key={user.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`app-topbar__user-item${active ? " is-current" : ""}`}
                data-testid={`user-option-${user.id}`}
                onClick={() => {
                  close();
                  chooseUiUser(stores.uiUser, user.id, () => getGatewayConnection().retryNow());
                }}
              >
                <span className="app-topbar__user-item-name">{user.name}</span>
                {active ? (
                  <span className="app-topbar__user-check" aria-hidden>
                    ✓
                  </span>
                ) : null}
              </button>
            );
          })}
          {adding ? (
            <AddUserForm testIdPrefix="user-menu" onDone={close} />
          ) : (
            <button
              type="button"
              role="menuitem"
              className="app-topbar__user-item app-topbar__user-add"
              data-testid="user-menu-add-open"
              onClick={() => setAdding(true)}
            >
              {t("user.add")}
            </button>
          )}
        </span>
      ) : null}
    </span>
  );
}

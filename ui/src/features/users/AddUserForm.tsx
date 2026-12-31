import { useState } from "react";
import { getGatewayConnection } from "../../app/gateway-connection.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { addUiUser } from "../../state/uiUserStore.ts";

// U3 (.goal/SPEC-needs-you-activity.md §3): the 「添加用户名」 form, shared by the entrance and
// the topbar menu. A created name is chosen at once: the connection is made as the new user.

export function AddUserForm({
  testIdPrefix,
  onDone,
}: {
  /** `user` for the entrance, `user-menu` for the topbar menu, `system-users` for 系统 › 用户:
   *  test ids are `<prefix>-add-…`. */
  testIdPrefix: "user" | "user-menu" | "system-users";
  onDone?: () => void;
}) {
  const { t } = useI18n();
  const stores = useStores();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const submit = async () => {
    if (!trimmed || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await addUiUser({
        store: stores.uiUser,
        request: (method, params) => getGatewayConnection().request(method, params),
        name: trimmed,
        reconnect: () => getGatewayConnection().retryNow(),
      });
      setName("");
      onDone?.();
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : String(cause);
      setError(t("user.addFailed", { error: text.slice(0, 200) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="user-add"
      data-testid={`${testIdPrefix}-add-form`}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <input
        className="user-add__name"
        data-testid={`${testIdPrefix}-add-name`}
        placeholder={t("user.addPlaceholder")}
        aria-label={t("user.addPlaceholder")}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button
        type="submit"
        className="btn user-add__confirm"
        data-testid={`${testIdPrefix}-add-confirm`}
        disabled={busy || !trimmed}
      >
        {t("user.addConfirm")}
      </button>
      {error ? (
        <p className="user-add__error" role="alert" data-testid={`${testIdPrefix}-add-error`}>
          {error}
        </p>
      ) : null}
    </form>
  );
}

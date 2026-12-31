import { useCallback, useSyncExternalStore } from "react";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { readStoredUiUser, saveStoredUiUser, type UiUser } from "../domain/ui-user.ts";
import type { GatewayHelloOk } from "../gateway/gateway.ts";
import type { GatewayRequest } from "../rpc/agents.ts";
import { useStoresOptional } from "./stores-context.tsx";

// U3 (.goal/SPEC-needs-you-activity.md §3): who is using the Control UI — the registry list the
// gateway holds (`ui.users.list`), the user the handshake resolved the connection to
// (`hello.user`), and whether the entrance has to ask. With `gateway.controlUi.multiUser` off
// the hello carries no user: the state stays unsupported and the app behaves as before.

export type UiUserState = {
  /** The users in the registry, as `ui.users.list` returned them (legacy identity first). */
  users: UiUser[];
  /** The user the gateway resolved this connection to; null when multi-user is off. */
  current: UiUser | null;
  /** The registry list has been asked for. */
  loaded: boolean;
  /** The gateway does not do multi-user (the switch is off, or an older gateway). */
  unsupported: boolean;
  /** Why the last list ask failed, when it did. */
  error: string | null;
  /** Bumps when the user picks a name, so selectors reading the stored pick re-run. */
  rev: number;
};

export const EMPTY_UI_USER_STATE: UiUserState = {
  users: [],
  current: null,
  loaded: false,
  unsupported: false,
  error: null,
  rev: 0,
};

export function createUiUserStore(): UseBoundStore<StoreApi<UiUserState>> {
  return create<UiUserState>()(() => ({ ...EMPTY_UI_USER_STATE }));
}

/**
 * Whether the entrance asks who is using: the registry list is in, multi-user is on, more than
 * one name is registered, and the name remembered in this browser is not the one the connection
 * resolved to. One name (or nothing remembered, or the switch off) never shows the screen.
 */
export function entranceNeeded(state: UiUserState): boolean {
  if (!state.loaded || state.unsupported || !state.current) {
    return false;
  }
  if (state.users.length <= 1) {
    return false;
  }
  return readStoredUiUser() !== state.current.id;
}

/** The users a `ui.users.list` payload names; malformed entries are dropped. */
export function usersFromListPayload(payload: unknown): UiUser[] {
  const raw = (payload as { users?: unknown } | null | undefined)?.users;
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: UiUser[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const record = entry as { id?: unknown; name?: unknown; legacy?: unknown };
    if (
      typeof record.id !== "string" ||
      !record.id ||
      typeof record.name !== "string" ||
      !record.name
    ) {
      continue;
    }
    out.push({
      id: record.id,
      name: record.name,
      ...(record.legacy === true ? { legacy: true } : {}),
    });
  }
  return out;
}

/**
 * What happens after a hello for the Control UI user: `hello.user` is who the connection was
 * resolved to (absent with the gateway's multi-user switch off); when the gateway has the
 * registry method, the list is read. A refused list is recorded and never throws — the app
 * goes on with the resolved user alone and the entrance does not show.
 */
export async function syncUiUsers(deps: {
  store: UseBoundStore<StoreApi<UiUserState>>;
  hello: GatewayHelloOk;
  request: GatewayRequest;
}): Promise<void> {
  const { store, hello, request } = deps;
  const current = hello.user ?? null;
  store.setState({ current, loaded: false, unsupported: current === null, error: null });
  if (!current) {
    store.setState({ users: [], loaded: true });
    return;
  }
  const methods = hello.features?.methods ?? [];
  if (!methods.includes("ui.users.list")) {
    store.setState({ users: [], loaded: true });
    return;
  }
  try {
    const payload = await request("ui.users.list", {});
    store.setState({ users: usersFromListPayload(payload), loaded: true, error: null });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    store.setState({ users: [], loaded: true, error: text.slice(0, 200) });
  }
}

/**
 * Remembers the pick and, when it is someone else than the connection's user, reconnects the
 * one connection as them (the connection reads the remembered name when it builds a client).
 */
export function chooseUiUser(
  store: UseBoundStore<StoreApi<UiUserState>>,
  id: string,
  reconnect: () => void,
): void {
  saveStoredUiUser(id);
  store.setState((state) => ({ rev: state.rev + 1 }));
  const current = store.getState().current;
  if (!current || current.id !== id) {
    reconnect();
  }
}

/** Adds a name to the registry (`ui.users.create`) and chooses the new user. */
export async function addUiUser(deps: {
  store: UseBoundStore<StoreApi<UiUserState>>;
  request: GatewayRequest;
  name: string;
  reconnect: () => void;
}): Promise<UiUser> {
  const payload = (await deps.request("ui.users.create", { name: deps.name })) as {
    user?: unknown;
    users?: unknown;
  } | null;
  const user = (payload?.user ?? null) as UiUser | null;
  if (!user || typeof user.id !== "string" || typeof user.name !== "string") {
    throw new Error("ui.users.create returned no user");
  }
  const users = usersFromListPayload(payload);
  deps.store.setState((state) => ({
    users: users.length > 0 ? users : [...state.users, user],
    loaded: true,
    error: null,
  }));
  chooseUiUser(deps.store, user.id, deps.reconnect);
  return user;
}

/** The current Control UI user in a component, or null outside the app's provider. */
export function useCurrentUiUser(): UiUser | null {
  const stores = useStoresOptional();
  const subscribe = useCallback(
    (listener: () => void) => (stores ? stores.uiUser.subscribe(listener) : () => {}),
    [stores],
  );
  const get = () => (stores ? stores.uiUser.getState().current : null);
  return useSyncExternalStore(subscribe, get, get);
}

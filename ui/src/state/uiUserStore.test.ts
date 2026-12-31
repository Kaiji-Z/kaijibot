import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStoredUiUser, saveStoredUiUser } from "../domain/ui-user.ts";
import type { GatewayHelloOk } from "../gateway/gateway.ts";
import type { GatewayRequest } from "../rpc/agents.ts";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  addUiUser,
  chooseUiUser,
  createUiUserStore,
  entranceNeeded,
  syncUiUsers,
  usersFromListPayload,
} from "./uiUserStore.ts";

// U3 (.goal/SPEC-needs-you-activity.md §3): the state behind the entrance — who the gateway
// says is connected, who is registered, and whether the screen has to ask.

const OPERATOR = { id: "operator", name: "Operator", legacy: true };
const KAIJI = { id: "kaiji", name: "Kaiji" };

let local: InstalledStorage;
beforeEach(() => {
  local = installFakeStorage("localStorage");
});
afterEach(() => {
  local.restore();
});

const helloWith = (user?: { id: string; name: string; legacy?: boolean }): GatewayHelloOk =>
  ({
    type: "hello-ok",
    protocol: 3,
    server: { version: "test" },
    features: { methods: ["ui.users.list"], events: [] },
    ...(user ? { user } : {}),
  }) as GatewayHelloOk;

describe("entranceNeeded", () => {
  it("asks when the list is in, more than one name exists, and none is remembered", () => {
    const store = createUiUserStore();
    store.setState({ users: [OPERATOR, KAIJI], loaded: true, current: OPERATOR });
    expect(entranceNeeded(store.getState())).toBe(true);
  });

  it("does not ask once the remembered name is the one the connection resolved to", () => {
    const store = createUiUserStore();
    store.setState({ users: [OPERATOR, KAIJI], loaded: true, current: KAIJI });
    saveStoredUiUser("kaiji");
    expect(entranceNeeded(store.getState())).toBe(false);
    // The remembered name is someone else than the connection's: ask again.
    saveStoredUiUser("operator");
    expect(entranceNeeded(store.getState())).toBe(true);
  });

  it("does not ask with one name, with the switch off, or before the list arrives", () => {
    const store = createUiUserStore();
    store.setState({ users: [OPERATOR], loaded: true, current: OPERATOR });
    expect(entranceNeeded(store.getState())).toBe(false);
    store.setState({ users: [], loaded: true, current: null, unsupported: true });
    expect(entranceNeeded(store.getState())).toBe(false);
    store.setState({ users: [OPERATOR, KAIJI], loaded: false, current: OPERATOR });
    expect(entranceNeeded(store.getState())).toBe(false);
  });
});

describe("syncUiUsers", () => {
  it("reads the registry after a hello that names a user", async () => {
    const store = createUiUserStore();
    const calls: Array<[string, unknown]> = [];
    const request: GatewayRequest = async <T>(method: string, params?: unknown): Promise<T> => {
      calls.push([method, params]);
      return { users: [OPERATOR, KAIJI] } as T;
    };
    await syncUiUsers({ store, hello: helloWith(KAIJI), request });
    expect(calls).toEqual([["ui.users.list", {}]]);
    expect(store.getState()).toMatchObject({
      users: [OPERATOR, KAIJI],
      current: KAIJI,
      loaded: true,
      unsupported: false,
      error: null,
    });
  });

  it("a hello without a user is the switch off: nothing is asked and the app stays as before", async () => {
    const store = createUiUserStore();
    const calls: string[] = [];
    const request: GatewayRequest = async <T>(method: string): Promise<T> => {
      calls.push(method);
      return {} as T;
    };
    await syncUiUsers({ store, hello: helloWith(undefined), request });
    expect(calls).toEqual([]);
    expect(store.getState()).toMatchObject({
      users: [],
      current: null,
      loaded: true,
      unsupported: true,
    });
  });

  it("a refused list is said on the store and never blocks the app", async () => {
    const store = createUiUserStore();
    await syncUiUsers({
      store,
      hello: helloWith(OPERATOR),
      request: async () => {
        throw new Error("gateway not connected");
      },
    });
    expect(store.getState()).toMatchObject({ users: [], loaded: true, unsupported: false });
    expect(store.getState().error).toContain("gateway not connected");
    expect(entranceNeeded(store.getState())).toBe(false);
  });
});

describe("usersFromListPayload", () => {
  it("keeps the users the gateway listed and drops anything else", () => {
    expect(
      usersFromListPayload({
        users: [OPERATOR, KAIJI, { id: "" }, null, { id: "x", name: 4 }],
      }),
    ).toEqual([OPERATOR, KAIJI]);
    expect(usersFromListPayload(null)).toEqual([]);
    expect(usersFromListPayload({ users: "nope" })).toEqual([]);
  });
});

describe("chooseUiUser", () => {
  it("remembers the pick and reconnects only when it is someone else than the connection's", () => {
    const store = createUiUserStore();
    store.setState({ current: OPERATOR, loaded: true, users: [OPERATOR, KAIJI] });
    let reconnects = 0;
    const reconnect = () => {
      reconnects += 1;
    };
    chooseUiUser(store, "operator", reconnect);
    expect(readStoredUiUser()).toBe("operator");
    expect(reconnects).toBe(0);
    chooseUiUser(store, "kaiji", reconnect);
    expect(readStoredUiUser()).toBe("kaiji");
    expect(reconnects).toBe(1);
  });
});

describe("addUiUser", () => {
  it("creates the name, keeps the list the gateway returned, and chooses the new user", async () => {
    const store = createUiUserStore();
    store.setState({ current: OPERATOR, loaded: true, users: [OPERATOR] });
    const calls: Array<[string, unknown]> = [];
    const ming = { id: "小明", name: "小明" };
    const request: GatewayRequest = async <T>(method: string, params?: unknown): Promise<T> => {
      calls.push([method, params]);
      return { user: ming, users: [OPERATOR, ming] } as T;
    };
    let reconnects = 0;
    const user = await addUiUser({
      store,
      request,
      name: "小明",
      reconnect: () => {
        reconnects += 1;
      },
    });
    expect(user).toEqual(ming);
    expect(calls).toEqual([["ui.users.create", { name: "小明" }]]);
    expect(store.getState().users).toEqual([OPERATOR, ming]);
    expect(readStoredUiUser()).toBe("小明");
    expect(reconnects).toBe(1);
  });
});

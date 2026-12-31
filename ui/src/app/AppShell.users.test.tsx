// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotPage } from "../features/bot/BotPage.tsx";
import type { GatewayHelloOk } from "../gateway/gateway.ts";
import { i18n } from "../i18n/index.ts";
import { useConnectionStore } from "../state/connectionStore.ts";
import { createOnHello } from "../state/initial-sync.ts";
import { StoresProvider } from "../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../state/stores.ts";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type FakeWebSocket,
  type InstalledFakeWebSocket,
} from "../test-fixtures/fake-websocket.ts";
import { AppShell } from "./AppShell.tsx";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";
import { appRouter } from "./router.ts";

// U3 (.goal/SPEC-needs-you-activity.md §3): who is using the Control UI. More than one
// registered name: the first screen asks, the pick is remembered and the connection is made as
// that user (U2's connect user). One name: the app opens as today — and the topbar menu stands
// all the same, because the first other name is added from it (2026-12-31: shipped with the menu
// behind "more than one name", a fresh install had no way to add a second one). The menu
// switches, and the bot page's own conversation follows the current user.

type UiUser = { id: string; name: string; legacy?: boolean };
const OPERATOR: UiUser = { id: "operator", name: "Operator", legacy: true };
const KAIJI: UiUser = { id: "kaiji", name: "Kaiji" };
const UI_USER_KEY = "kaijibot.uiUser";

let media: ReturnType<typeof installFakeLayoutMedia>;
let local: InstalledStorage;
let sockets: InstalledFakeWebSocket;
let stores: AppStores;
/** What runs after a hello — the app's own hello hook (main.tsx), against this test's stores. */
let onHello: ((hello: GatewayHelloOk) => Promise<void>) | null = null;

type Frame = {
  id?: string;
  type?: string;
  method?: string;
  params?: { user?: { id?: string }; sessionKey?: string; key?: string; name?: string };
};

/** The hello-ok a gateway with `gateway.controlUi.multiUser` on sends for `user`; with the
 *  switch off (`user` null) it names no user and has no registry method. */
function helloOk(user: UiUser | null) {
  return {
    type: "hello-ok",
    protocol: 3,
    server: { version: "t" },
    features: { methods: user ? ["ui.users.list"] : [], events: [] },
    ...(user ? { user } : {}),
  };
}

/** Answers one socket the way the gateway does: `connect` resolves `params.user` against the
 *  registry (the legacy identity when nobody is named), `ui.users.list`/`create` answer from it,
 *  and everything else the app asks (the hello pull, chat.history, subscriptions) is empty.
 *  `multiUser: false` is a gateway with its switch off: no user is named and nobody is switched. */
function wireSocket(socket: FakeWebSocket, users: UiUser[], options: { multiUser?: boolean } = {}) {
  const multiUser = options.multiUser ?? true;
  socket.onSend = (raw: string) => {
    const frame = JSON.parse(raw) as Frame;
    if (frame.type !== "req") {
      return;
    }
    if (frame.method === "connect") {
      if (!multiUser) {
        socket.receive({ type: "res", id: frame.id, ok: true, payload: helloOk(null) });
        return;
      }
      const wanted = frame.params?.user?.id;
      if (wanted && wanted !== "operator") {
        const found = users.find((u) => u.id === wanted);
        if (!found) {
          socket.receive({
            type: "res",
            id: frame.id,
            ok: false,
            error: {
              code: "INVALID_REQUEST",
              message: `unknown user: ${wanted}`,
              details: { code: "UNKNOWN_USER", reason: "UNKNOWN_USER", userId: wanted },
            },
          });
          return;
        }
        socket.receive({ type: "res", id: frame.id, ok: true, payload: helloOk(found) });
        return;
      }
      const legacy = users.find((u) => u.legacy) ?? OPERATOR;
      socket.receive({ type: "res", id: frame.id, ok: true, payload: helloOk(legacy) });
      return;
    }
    if (frame.method === "ui.users.list") {
      socket.receive({ type: "res", id: frame.id, ok: true, payload: { users } });
      return;
    }
    if (frame.method === "ui.users.create") {
      const name = (frame.params?.name ?? "").trim();
      const created = { id: name.toLowerCase(), name };
      users.push(created);
      socket.receive({
        type: "res",
        id: frame.id,
        ok: true,
        payload: { user: created, users },
      });
      return;
    }
    if (frame.method === "sessions.messages.subscribe") {
      socket.receive({
        type: "res",
        id: frame.id,
        ok: true,
        payload: { subscribed: true, key: frame.params?.key },
      });
      return;
    }
    socket.receive({ type: "res", id: frame.id, ok: true, payload: { messages: [] } });
  };
}

/** Opens the socket and waits for the connect frame; checks the user it names. */
async function connectFrame(
  socket: FakeWebSocket,
  expectedUser: string | null | undefined,
): Promise<Frame> {
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(socket.sentFrames().some((frame) => (frame as Frame).method === "connect")).toBe(true);
  });
  const frame = socket.sentFrames().find((f) => (f as Frame).method === "connect") as Frame;
  if (expectedUser === null) {
    expect(frame.params?.user).toBeUndefined();
  } else if (expectedUser !== undefined) {
    expect(frame.params?.user).toEqual({ id: expectedUser });
  }
  return frame;
}

function boot(children?: React.ReactNode) {
  media = installFakeLayoutMedia("phone");
  stores = createAppStores();
  onHello = createOnHello({
    stores,
    navigate: (route, params, options) => appRouter.navigate(route, params, options),
    hash: () => window.location.hash,
  });
  return render(
    <StoresProvider value={stores}>
      <AppShell>{children}</AppShell>
    </StoresProvider>,
  );
}

const historyKeysOf = (socket: FakeWebSocket): string[] =>
  socket
    .sentFrames()
    .filter((frame) => (frame as Frame).method === "chat.history")
    .map((frame) => (frame as Frame).params?.sessionKey ?? "");

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  window.history.replaceState(null, "", "/");
  useConnectionStore.getState().reset();
  // The app's hooks (main.tsx): every gateway frame into the stores, and the hello pull. The
  // closures read the test's current stores, so the singleton created once serves every test.
  configureGatewayConnection("ws://127.0.0.1:5174/ws", {
    emit: (frame) => stores?.dispatch(frame),
    onHello: (hello) => {
      void onHello?.(hello);
    },
  });
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  media.restore();
  local.restore();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("the Control UI entrance — who is using", () => {
  it("two names ask first; the pick is remembered and the connection is made as that user", async () => {
    const users = [OPERATOR, KAIJI];
    boot();
    const first = sockets.last();
    wireSocket(first, users);
    await connectFrame(first, null);
    await waitFor(() => expect(screen.getByTestId("user-entrance")).toBeTruthy());
    // The app's shell is not drawn behind the entrance.
    expect(screen.queryByTestId("app-topbar")).toBeNull();
    expect(screen.getByTestId("user-option-operator").textContent).toContain("Operator");
    expect(screen.getByTestId("user-option-kaiji").textContent).toContain("Kaiji");

    fireEvent.click(screen.getByTestId("user-option-kaiji"));
    expect(window.localStorage.getItem(UI_USER_KEY)).toBe("kaiji");
    await waitFor(() => expect(sockets.count()).toBe(2));
    const second = sockets.last();
    wireSocket(second, users);
    await connectFrame(second, "kaiji");
    await waitFor(() => expect(screen.queryByTestId("user-entrance")).toBeNull());
    expect(screen.getByTestId("app-topbar")).toBeTruthy();
    expect(stores.uiUser.getState().current).toEqual({ id: "kaiji", name: "Kaiji" });
  });

  it("one name walks straight into the app, as today", async () => {
    boot();
    const first = sockets.last();
    wireSocket(first, [OPERATOR]);
    await connectFrame(first, null);
    await waitFor(() => expect(stores.uiUser.getState().loaded).toBe(true));
    expect(screen.queryByTestId("user-entrance")).toBeNull();
    expect(screen.getByTestId("app-topbar")).toBeTruthy();
    expect(stores.uiUser.getState().current).toMatchObject({ id: "operator", legacy: true });
  });

  it("one name still carries the topbar menu: the first other name is added from it", async () => {
    // A fresh install has the legacy name alone and no registry file. Until 2026-12-31 the menu
    // stood behind "more than one name" — and so did the entrance's add form — so the Control UI
    // had no way to add a second name at all; the feature could not turn itself on.
    const users = [OPERATOR];
    boot();
    const first = sockets.last();
    wireSocket(first, users);
    await connectFrame(first, null);
    await waitFor(() => expect(stores.uiUser.getState().loaded).toBe(true));
    // No entrance: one name walks in. The bar says who is using, and opens the add form.
    expect(screen.queryByTestId("user-entrance")).toBeNull();
    const menu = await screen.findByTestId("user-menu");
    expect(menu.textContent).toContain("Operator");
    // The bar is marked as carrying the user control, so a narrow one gives up the brand as it
    // does with two names (styles/index.css, `.app-topbar[data-user-menu]`).
    expect(screen.getByTestId("app-topbar").getAttribute("data-user-menu")).toBe("true");
    fireEvent.click(menu);
    expect(screen.getByTestId("user-option-operator").textContent).toContain("Operator");
    fireEvent.click(screen.getByTestId("user-menu-add-open"));
    fireEvent.change(screen.getByTestId("user-menu-add-name"), { target: { value: "Kaiji" } });
    fireEvent.click(screen.getByTestId("user-menu-add-confirm"));
    await waitFor(() => expect(sockets.count()).toBe(2));
    const second = sockets.last();
    wireSocket(second, users);
    // The new name is who the app goes on as, as it is at the entrance.
    await connectFrame(second, "kaiji");
    expect(window.localStorage.getItem(UI_USER_KEY)).toBe("kaiji");
    await waitFor(() => expect(stores.uiUser.getState().current).toEqual(KAIJI));
    expect(screen.queryByTestId("user-entrance")).toBeNull();
    expect(screen.getByTestId("user-menu").textContent).toContain("Kaiji");
  });

  it("with the gateway's multi-user switch off the bar carries no user menu", async () => {
    boot();
    const first = sockets.last();
    wireSocket(first, [OPERATOR], { multiUser: false });
    await connectFrame(first, null);
    await waitFor(() => expect(stores.uiUser.getState().loaded).toBe(true));
    expect(stores.uiUser.getState().unsupported).toBe(true);
    expect(screen.queryByTestId("user-entrance")).toBeNull();
    expect(screen.queryByTestId("user-menu")).toBeNull();
    expect(screen.getByTestId("app-topbar").getAttribute("data-user-menu")).toBeNull();
  });

  it("a name can be added at the entrance, and the new user is who the app goes on as", async () => {
    const users = [OPERATOR, KAIJI];
    boot();
    const first = sockets.last();
    wireSocket(first, users);
    await connectFrame(first, null);
    await waitFor(() => expect(screen.getByTestId("user-entrance")).toBeTruthy());
    fireEvent.click(screen.getByTestId("user-add-open"));
    fireEvent.change(screen.getByTestId("user-add-name"), { target: { value: "Rin" } });
    fireEvent.click(screen.getByTestId("user-add-confirm"));
    await waitFor(() => expect(sockets.count()).toBe(2));
    const second = sockets.last();
    wireSocket(second, users);
    await connectFrame(second, "rin");
    await waitFor(() => expect(screen.queryByTestId("user-entrance")).toBeNull());
    expect(stores.uiUser.getState().current).toEqual({ id: "rin", name: "Rin" });
  });

  it("the topbar menu switches user, and the bot page's own conversation follows", async () => {
    window.localStorage.setItem(UI_USER_KEY, "kaiji");
    window.history.replaceState(null, "", "/bot?id=main");
    const users = [OPERATOR, KAIJI];
    boot(<BotPage />);
    const first = sockets.last();
    wireSocket(first, users);
    await connectFrame(first, "kaiji");
    // Remembered name equals the resolved one: no entrance.
    await waitFor(() => expect(stores.uiUser.getState().loaded).toBe(true));
    expect(screen.queryByTestId("user-entrance")).toBeNull();
    await waitFor(() => expect(historyKeysOf(first)).toContain("agent:main:ui:kaiji"));

    const menu = await screen.findByTestId("user-menu");
    expect(menu.textContent).toContain("Kaiji");
    fireEvent.click(menu);
    expect(screen.getByTestId("user-menu-list")).toBeTruthy();
    fireEvent.click(screen.getByTestId("user-option-operator"));
    expect(window.localStorage.getItem(UI_USER_KEY)).toBe("operator");
    await waitFor(() => expect(sockets.count()).toBe(2));
    const second = sockets.last();
    wireSocket(second, users);
    await connectFrame(second, "operator");
    await waitFor(() => expect(historyKeysOf(second)).toContain("agent:main:main"));
    expect(stores.uiUser.getState().current).toMatchObject({ id: "operator", legacy: true });
  });
});

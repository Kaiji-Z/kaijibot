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
// that user (U2's connect user). One name: the app opens as today. The topbar menu switches,
// and the bot page's own conversation follows the current user.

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

/** The hello-ok a gateway with `gateway.controlUi.multiUser` on sends for `user`. */
function helloOk(user: UiUser) {
  return {
    type: "hello-ok",
    protocol: 3,
    server: { version: "t" },
    features: { methods: ["ui.users.list"], events: [] },
    user,
  };
}

/** Answers one socket the way the gateway does: `connect` resolves `params.user` against the
 *  registry (the legacy identity when nobody is named), `ui.users.list`/`create` answer from it,
 *  and everything else the app asks (the hello pull, chat.history, subscriptions) is empty. */
function wireSocket(socket: FakeWebSocket, users: UiUser[]): void {
  socket.onSend = (raw: string) => {
    const frame = JSON.parse(raw) as Frame;
    if (frame.type !== "req") {
      return;
    }
    if (frame.method === "connect") {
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

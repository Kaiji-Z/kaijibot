// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { Location } from "../../app/router.ts";
import type { GatewayHelloOk } from "../../gateway/gateway.ts";
import { i18n } from "../../i18n/index.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import { installFakeLayoutMedia } from "../../test-fixtures/fake-match-media.ts";
import { installFakeStorage, type InstalledStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { ConversationNav } from "../conversations/ConversationNav.tsx";
import { HomePage, previewLine } from "./HomePage.tsx";

// Spec §14.4: 「还没有对话」 is a statement about a bot's sessions, and until the sessions are
// in it is not known. Every card and row used to say it for the seconds a booting gateway took
// to answer (seen live 2026-12-22) — they wait instead, as a bar or as nothing.

const HELLO: GatewayHelloOk = {
  type: "hello-ok",
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

let media: ReturnType<typeof installFakeLayoutMedia>;
let local: InstalledStorage;
let sockets: InstalledFakeWebSocket;
let stores: AppStores;

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  window.history.replaceState(null, "", "/");
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  media?.restore();
  local.restore();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

function oneBot() {
  act(() => {
    stores.bots
      .getState()
      .agentList({ bots: [{ id: "main", name: "main", isDefault: true }], defaultId: "main" });
  });
}

function sessionsArrive() {
  act(() => {
    stores.bots.getState().sessionSnapshot([]);
  });
}

describe("a card before the sessions are in", () => {
  it("an idle card waits instead of saying there is no conversation", () => {
    media = installFakeLayoutMedia("wide");
    render(
      <StoresProvider value={stores}>
        <HomePage />
      </StoresProvider>,
    );
    act(() => {
      useConnectionStore.getState().connected(HELLO);
    });
    oneBot();
    const line = screen.getByTestId("bot-cards").querySelector('[data-testid="step-line"]');
    expect(line?.textContent).toBe("");
    expect(line?.getAttribute("data-waiting")).toBe("true");
    expect(screen.queryByText("No conversation yet")).toBeNull();
    sessionsArrive();
    expect(line?.textContent).toBe("No conversation yet");
    expect(line?.getAttribute("data-waiting")).toBeNull();
  });

  it("a reply that opens with a code fence previews its words, and no fence", () => {
    expect(previewLine("```python\nimport os\n```\n\n结果如下")).toBe("import os\n结果如下");
    expect(previewLine('```\n{"a":1}\n```')).toBe('{"a":1}');
    expect(previewLine("好的，完成了")).toBe("好的，完成了");
    // The words as said, not as marked (a bot's row read 「**结论：9.9 更大。**」, live
    // 2026-12-22).
    expect(previewLine("**结论：9.9 更大。**")).toBe("结论：9.9 更大。");
    expect(previewLine("改了 [README](x) 和 `ui/src/app.ts`")).toBe("改了 README 和 ui/src/app.ts");
  });
});

describe("a row of the conversations list before the sessions are in", () => {
  it("an idle row says nothing about a conversation until the sessions arrive", () => {
    const location: Location = { dir: "/", route: "", params: {}, unknown: false };
    render(
      <StoresProvider value={stores}>
        <ConversationNav route={location} />
      </StoresProvider>,
    );
    oneBot();
    expect(screen.getByTestId("conv-step-main").textContent).toBe("");
    sessionsArrive();
    expect(screen.getByTestId("conv-step-main").textContent).toBe("No conversation yet");
  });
});

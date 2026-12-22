// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureGatewayConnection,
  getGatewayConnection,
} from "../../../app/gateway-connection.ts";
import { CHAT_COMMANDS } from "../../../domain/chat-commands.ts";
import { i18n } from "../../../i18n/index.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { installFakeStorage } from "../../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../../test-fixtures/fake-websocket.ts";
import { Composer } from "./Composer.tsx";

// Spec 5.6: three send modes each call the right method; `/new` does sessions.reset(reason:"new")
// (the timeline divider is the page's business); `/model` and `/think` do sessions.patch; a failed
// send keeps the text in the box with an inline error.

let sockets: InstalledFakeWebSocket;
/** A fresh instance per test: the composer keeps its draft in the stores (spec §14.4). */
let stores: ReturnType<typeof createAppStores>;

async function respondOk(method: string) {
  const socket = sockets.last();
  const frame = socket
    .sentFrames()
    .filter((candidate) => (candidate as { method?: string }).method === method)
    .at(-1) as { id: string } | undefined;
  if (!frame) {
    throw new Error(`no ${method} frame to answer`);
  }
  socket.receive({ type: "res", id: frame.id, ok: true, payload: {} });
  // Let the client route the res and the composer's continuation land before asserting.
  await act(async () => {});
}

function lastFrame(
  method: string,
): { method?: string; params?: Record<string, unknown> } | undefined {
  const socket = sockets.last();
  return socket
    .sentFrames()
    .filter((frame) => (frame as { method?: string }).method === method)
    .at(-1) as { method?: string; params?: Record<string, unknown> } | undefined;
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  stores = createAppStores();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

async function boot(running = false) {
  const view = render(
    <StoresProvider value={stores}>
      <Composer
        sessionKey="agent:main:main"
        botName="main"
        running={running}
        model="zai/glm-5.3-flash"
        thinkingLevel="auto"
        onSend={() => {}}
        onNewTopic={() => {}}
      />
    </StoresProvider>,
  );
  // The composer's effect starts the connection; complete the challenge → connect → hello
  // handshake so requests are accepted (the same flow gateway.test drives).
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(
      socket.sentFrames().some((frame) => (frame as { method?: string }).method === "connect"),
    ).toBe(true);
  });
  const connect = socket
    .sentFrames()
    .find((frame) => (frame as { method?: string }).method === "connect")!;
  socket.receive({
    type: "res",
    id: (connect as { id: string }).id,
    ok: true,
    payload: {
      type: "hello-ok",
      protocol: 3,
      server: { version: "t" },
      features: { methods: [], events: [] },
    },
  });
  return view;
}

async function typeAndSubmit(text: string) {
  const input = screen.getByTestId("composer-input");
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest("form")!);
  // The request goes out synchronously; flush the microtasks it needs. There is no fake server
  // answering, so the promise stays pending (busy stays) — assert frames, not the button.
  await act(async () => {});
}

describe("Composer", () => {
  it("idle mode sends chat.send with sessionKey, message and an idempotencyKey", async () => {
    await boot(false);
    await typeAndSubmit("你好");
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    const params = lastFrame("chat.send")!.params!;
    expect(params.sessionKey).toBe("agent:main:main");
    expect(params.message).toBe("你好");
    expect(String(params.idempotencyKey)).toMatch(/^ui-/);
  });

  it("running mode defaults to 补一句 (sessions.steer) and 排队 switches to sessions.send", async () => {
    await boot(true);
    await typeAndSubmit("换一个方向");
    await waitFor(() => expect(lastFrame("sessions.steer")).toBeDefined());
    await respondOk("sessions.steer");
    expect(lastFrame("sessions.steer")!.params).toEqual({
      key: "agent:main:main",
      message: "换一个方向",
    });

    fireEvent.click(screen.getByRole("button", { name: "排队" }));
    await typeAndSubmit("先别发，排着");
    await waitFor(() => expect(lastFrame("sessions.send")).toBeDefined());
    await respondOk("sessions.send");
    expect(lastFrame("sessions.send")!.params).toEqual({
      key: "agent:main:main",
      message: "先别发，排着",
    });
  });

  it("Enter sends from a keyboard; Shift+Enter keeps the line; a phone keyboard keeps Enter as a break", async () => {
    // jsdom has no matchMedia: answer like a mouse-and-keyboard pointer for the first half.
    const fine = (query: string): MediaQueryList =>
      ({ matches: query === "(pointer: fine)", media: query }) as MediaQueryList;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: fine,
    });
    try {
      await boot(false);
      const input = screen.getByTestId("composer-input");
      fireEvent.change(input, { target: { value: "第一行" } });
      fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
      await act(async () => {});
      expect(lastFrame("chat.send")).toBeUndefined();
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
      expect(lastFrame("chat.send")!.params!.message).toBe("第一行");
      // The icon-only send button still carries the mode's word as its name.
      expect(screen.getByTestId("composer-send").getAttribute("aria-label")).toBe("发送");
      expect(screen.getByTestId("composer-send").textContent).toBe("发送");
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: undefined,
      });
    }
  });

  it("on a phone keyboard Enter is a line break, and the button sends", async () => {
    const coarse = (query: string): MediaQueryList =>
      ({ matches: false, media: query }) as MediaQueryList;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: coarse,
    });
    try {
      await boot(false);
      const input = screen.getByTestId("composer-input");
      fireEvent.change(input, { target: { value: "第一行" } });
      fireEvent.keyDown(input, { key: "Enter" });
      await act(async () => {});
      expect(lastFrame("chat.send")).toBeUndefined();
      await typeAndSubmit("第一行\n第二行");
      expect(lastFrame("chat.send")!.params!.message).toBe("第一行\n第二行");
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: undefined,
      });
    }
  });

  it("/new runs sessions.reset with reason new; the text box clears", async () => {
    await boot(false);
    await typeAndSubmit("/new");
    await waitFor(() => expect(lastFrame("sessions.reset")).toBeDefined());
    await respondOk("sessions.reset");
    expect(lastFrame("sessions.reset")!.params).toEqual({ key: "agent:main:main", reason: "new" });
    expect(screen.getByTestId("composer-input").textContent).toBe("");
  });

  it("/model and /think call sessions.patch with the right fields", async () => {
    await boot(false);
    await typeAndSubmit("/model zai/glm-5.1");
    await waitFor(() => expect(lastFrame("sessions.patch")).toBeDefined());
    expect(lastFrame("sessions.patch")!.params).toEqual({
      key: "agent:main:main",
      model: "zai/glm-5.1",
    });
    await respondOk("sessions.patch");
    await typeAndSubmit("/think high");
    await waitFor(() => {
      const frames = sockets
        .last()
        .sentFrames()
        .filter((f) => (f as { method?: string }).method === "sessions.patch");
      expect(frames.length).toBeGreaterThanOrEqual(2);
    });
    await respondOk("sessions.patch");
    expect(lastFrame("sessions.patch")!.params).toEqual({
      key: "agent:main:main",
      thinkingLevel: "high",
    });
    // A bad level is rejected inline, the text stays.
    await typeAndSubmit("/think turbo");
    expect(screen.getByTestId("composer-error").textContent).toContain("auto/low/medium/high/max");
    expect(screen.getByTestId("composer-input").textContent).toBe("/think turbo");
  });

  it("the toolbar slash button opens the whole command list over an empty box", async () => {
    await boot(false);
    expect(screen.queryByRole("listbox", { name: "命令面板" })).toBeNull();
    fireEvent.click(screen.getByTestId("composer-slash"));
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(8);
    // Picking one fills the box with the command and closes the panel.
    fireEvent.click(options[0]!);
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toMatch(/^\//);
    expect(screen.queryByRole("listbox", { name: "命令面板" })).toBeNull();
  });

  it("/model with no argument is refused inline, not sent to the bot", async () => {
    await boot(false);
    await typeAndSubmit("/model");
    expect(screen.getByTestId("composer-error").textContent).toContain("/model");
    expect(lastFrame("chat.send")).toBeUndefined();
    expect(lastFrame("sessions.patch")).toBeUndefined();
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("/model");
  });

  it("/model keeps the picked model on this conversation's chip", async () => {
    await boot(false);
    await typeAndSubmit("/model zai/glm-5.1");
    await waitFor(() => expect(lastFrame("sessions.patch")).toBeDefined());
    await respondOk("sessions.patch");
    expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.1");
  });

  it("a pass-through command goes out verbatim as chat.send; the panel lists the table", async () => {
    await boot(false);
    const input = screen.getByTestId("composer-input");
    fireEvent.change(input, { target: { value: "/" } });
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThanOrEqual(5);
    expect(options.length).toBeLessThanOrEqual(8);
    // The table covers the §6 core commands.
    for (const name of ["new", "model", "think", "status", "approve", "usage", "stop", "reset"]) {
      expect(CHAT_COMMANDS.some((command) => command.name === name)).toBe(true);
    }
    await typeAndSubmit("/export-session");
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    expect(lastFrame("chat.send")!.params!.message).toBe("/export-session");
  });

  it("a failed send keeps the text and shows the error", async () => {
    await boot(false);
    const input = screen.getByTestId("composer-input");
    act(() => {
      const socket = sockets.last();
      socket.close(1006, "gone");
    });
    fireEvent.change(input, { target: { value: "这条会失败" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByTestId("composer-error")).toBeDefined());
    expect(screen.getByTestId("composer-input").textContent).toBe("这条会失败");
  });
});

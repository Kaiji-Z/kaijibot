// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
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

async function respond(method: string, payload: unknown) {
  const socket = sockets.last();
  const frame = socket
    .sentFrames()
    .filter((candidate) => (candidate as { method?: string }).method === method)
    .at(-1) as { id: string } | undefined;
  if (!frame) {
    throw new Error(`no ${method} frame to answer`);
  }
  socket.receive({ type: "res", id: frame.id, ok: true, payload });
  // Let the client route the res and the composer's continuation land before asserting.
  await act(async () => {});
}

async function respondOk(method: string) {
  await respond(method, {});
}

/** Answers the newest `method` request the way a gateway refuses it. */
async function respondFailed(method: string, message: string) {
  const socket = sockets.last();
  const frame = socket
    .sentFrames()
    .filter((candidate) => (candidate as { method?: string }).method === method)
    .at(-1) as { id: string } | undefined;
  if (!frame) {
    throw new Error(`no ${method} frame to answer`);
  }
  socket.receive({
    type: "res",
    id: frame.id,
    ok: false,
    error: { code: "INVALID_REQUEST", message },
  });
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

function countFrames(method: string): number {
  return sockets
    .last()
    .sentFrames()
    .filter((frame) => (frame as { method?: string }).method === method).length;
}

/** Answers what the model picker asks for when it opens: the catalog, the providers that hold
 *  a key, the config (for the favorites) and the registered vendor backends (the agent row).
 *  `noConfig` refuses the config the way a gateway refuses a client without the scope for it;
 *  `noBackends` is a gateway without `acp.backends`. */
async function answerCatalog(
  models: unknown[],
  options: {
    configured?: string[];
    favorites?: string[];
    noConfig?: boolean;
    backends?: string[];
    noBackends?: boolean;
  } = {},
) {
  await respond("models.list", { models });
  await respond("auth.listProviderStatus", { providers: options.configured ?? ["zai"] });
  if (options.noBackends) {
    await respondFailed("acp.backends", "unknown method");
  } else {
    await respond("acp.backends", {
      backends: (options.backends ?? []).map((id) => ({ id, healthy: true })),
    });
  }
  if (options.noConfig) {
    await respondFailed("config.get", "forbidden");
    return;
  }
  const favorites = Object.fromEntries((options.favorites ?? []).map((ref) => [ref, {}]));
  await respond("config.get", {
    exists: true,
    valid: true,
    hash: "h1",
    resolved: { agents: { defaults: { models: favorites } } },
  });
}

const inputValue = () => (screen.getByTestId("composer-input") as HTMLTextAreaElement).value;

/** The vendor account's models, as its agent states them. */
const VENDOR_MODELS = [
  { id: "gemini-4-carbon-low", name: "Gemini Carbon (Low)" },
  { id: "gemini-4-neon-high", name: "Gemini Neon (High)" },
];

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

/** The composer as the page mounts it; `over` stands for what the page hands down (the row). */
type PageOver = {
  model?: string;
  defaultModel?: string;
  thinkingLevel?: string;
  vendor?: ComponentProps<typeof Composer>["vendor"];
};

function page(over: PageOver = {}) {
  return (
    <StoresProvider value={stores}>
      <Composer
        sessionKey="agent:main:main"
        botName="main"
        running={false}
        model="zai/glm-5.3-flash"
        thinkingLevel="auto"
        onSend={() => {}}
        onNewTopic={() => {}}
        {...over}
      />
    </StoresProvider>
  );
}

/** `hello.policy` stands for what the gateway announced at hello; left out, it announced no
 *  frame limit (an older gateway). */
async function boot(running = false, over: PageOver = {}, hello: { maxPayload?: number } = {}) {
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
        {...over}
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
      ...(hello.maxPayload === undefined ? {} : { policy: { maxPayload: hello.maxPayload } }),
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

  // Chat-parity B1: while a run is on, the composer itself has a stop key — one tap, no confirm
  // (the process block's and the step bar's keep their two taps). The send key stays what it
  // was: the mode's word, for 补一句 or 排队.
  it("while a run is on, the composer shows a stop key beside the send key: one tap sends chat.abort for the session", async () => {
    await boot(true);
    const stop = screen.getByTestId("composer-stop");
    expect(stop.getAttribute("aria-label")).toBe("停止");
    expect(stop.getAttribute("type")).toBe("button");
    // The send key keeps its own name and its own job.
    expect(screen.getByTestId("composer-send").getAttribute("aria-label")).toBe("补一句");

    fireEvent.click(stop);
    await waitFor(() => expect(lastFrame("chat.abort")).toBeDefined());
    expect(lastFrame("chat.abort")!.params).toEqual({ sessionKey: "agent:main:main" });
    await respondOk("chat.abort");
    // One tap is one request.
    expect(countFrames("chat.abort")).toBe(1);
  });

  it("no stop key while the session is idle", async () => {
    await boot(false);
    expect(screen.queryByTestId("composer-stop")).toBeNull();
    expect(screen.getByTestId("composer-send").getAttribute("aria-label")).toBe("发送");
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

  // The slash key's picture is the "/" on a key cap — the key one presses for a command (operator
  // 2026-12-28). Until then it was the bare slash, a lone stroke at the toolbar's end.
  it("the slash key shows the slash on a key cap, not a bare stroke", async () => {
    await boot(false);
    const icon = screen.getByTestId("composer-slash").querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.querySelector("rect")).not.toBeNull(); // the cap
    const slash = icon?.querySelector("path")?.getAttribute("d") ?? "";
    // Leaning like "/": from the upper right to the lower left.
    const [x1, y1, x2, y2] = slash.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
    expect(x1).toBeGreaterThan(x2 ?? 0);
    expect(y1).toBeLessThan(y2 ?? 0);
  });

  it("/model with no argument is refused inline, not sent to the bot", async () => {
    await boot(false);
    await typeAndSubmit("/model");
    expect(screen.getByTestId("composer-error").textContent).toContain("/model");
    expect(lastFrame("chat.send")).toBeUndefined();
    expect(lastFrame("sessions.patch")).toBeUndefined();
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("/model");
  });

  it("/model patches the session; the chip follows once the row says so", async () => {
    const view = await boot(false);
    await typeAndSubmit("/model zai/glm-5.1");
    await waitFor(() => expect(lastFrame("sessions.patch")).toBeDefined());
    await respondOk("sessions.patch");
    // The box keeps no copy of its own: the chip changes when the session row does (the page
    // hands the row down after `sessions.changed`), so a refused pick can never be shown.
    expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.3-flash");
    view.rerender(page({ model: "zai/glm-5.1", defaultModel: "zai/glm-5.3-flash" }));
    expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.1");
  });

  it("the chips read the session's own model and thinking level", async () => {
    // A reload finds what was picked before: the page passes the session row's own values.
    await boot(false, { model: "zai/glm-5.1", thinkingLevel: "high" });
    expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.1");
    expect(screen.getByTestId("composer-think").textContent).toContain("high");
  });

  it("the model chip opens the picker; a picked model patches the session, 恢复默认 clears it", async () => {
    const view = await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    expect(screen.queryByTestId("model-picker")).toBeNull();
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    expect(lastFrame("models.list")!.params).toEqual({ fullCatalog: false });
    // Beside the catalog the picker asks what tells it how far to cut the list: the providers
    // that hold a key, and the favorites (read off the config).
    expect(lastFrame("auth.listProviderStatus")!.params).toEqual({});
    expect(lastFrame("config.get")!.params).toEqual({});
    await answerCatalog(
      [
        { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
        { provider: "zai", id: "glm-5.1", name: "GLM 5.1", reasoning: true },
        { provider: "deepseek", id: "deepseek-chat" },
      ],
      { configured: ["zai", "deepseek"] },
    );
    const current = screen.getByTestId("model-option-zai/glm-5.3-flash");
    expect(current.textContent).toContain("GLM 5.3 Flash");
    expect(current.getAttribute("aria-selected")).toBe("true");
    // A `//` line set among the JSX children is text, not a comment: one showed in the panel
    // (320px, 2026-12-25) and no test saw it.
    expect(screen.getByTestId("model-picker").textContent).not.toContain("//");
    // The session is on the bot's model: there is nothing to go back from yet.
    expect(screen.queryByTestId("model-option-default")).toBeNull();
    // The list is one provider at a time: deepseek is behind its own chip.
    expect(screen.queryByTestId("model-option-deepseek/deepseek-chat")).toBeNull();
    fireEvent.click(screen.getByTestId("model-provider-deepseek"));
    fireEvent.click(screen.getByTestId("model-option-deepseek/deepseek-chat"));
    await waitFor(() => expect(lastFrame("sessions.patch")).toBeDefined());
    expect(lastFrame("sessions.patch")!.params).toEqual({
      key: "agent:main:main",
      model: "deepseek/deepseek-chat",
    });
    await respondOk("sessions.patch");
    expect(screen.queryByTestId("model-picker")).toBeNull();
    view.rerender(page({ model: "deepseek/deepseek-chat", defaultModel: "zai/glm-5.3-flash" }));
    expect(screen.getByTestId("composer-model-chip").textContent).toContain(
      "deepseek/deepseek-chat",
    );

    // Opened again, the session has a model of its own: 恢复默认 clears it with an explicit null.
    const before = countFrames("sessions.patch");
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    // It opens on the provider the session runs on now, with the session's model selected.
    expect(screen.getByTestId("model-provider-deepseek").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(
      screen.getByTestId("model-option-deepseek/deepseek-chat").getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.click(screen.getByTestId("model-option-default"));
    await waitFor(() => expect(countFrames("sessions.patch")).toBe(before + 1));
    expect(lastFrame("sessions.patch")!.params).toEqual({
      key: "agent:main:main",
      model: null,
    });
    await respondOk("sessions.patch");
    view.rerender(page({ model: "zai/glm-5.3-flash", defaultModel: "zai/glm-5.3-flash" }));
    expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.3-flash");
    // The catalog is not asked for again on the second open.
    expect(countFrames("models.list")).toBe(1);
  });

  it("on a vendor's own agent the picker opens on that agent, its models listed; a pick switches the live session there", async () => {
    // The conversation was moved to the vendor (`/model antigravity/<id>`), so the chip names
    // its model. Three levels since 2027-01-02 (智能体 → 提供商 → 模型): the vendor is an agent
    // of the top row, KaijiBot's own providers an agent away. Its models are what the session's
    // agent states, not the catalog of KaijiBot's own providers.
    const view = await boot(false, {
      model: "antigravity/gemini-4-carbon-low",
      vendor: {
        conversation: "switched",
        backend: "antigravity",
        current: "gemini-4-carbon-low",
        models: VENDOR_MODELS,
      },
    });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    // The picker does not ask the gateway where the conversation runs: the page does, once per
    // conversation, and hands the answer down.
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    expect(countFrames("acp.session.models")).toBe(0);
    await answerCatalog([{ provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }], {
      configured: ["zai"],
    });
    // It opens on the vendor's agent — the one in use — and the model the session runs is marked.
    expect(screen.getByTestId("model-agent-antigravity").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("model-agent-kaijibot")).toBeDefined();
    // A vendor is one provider, itself: no provider row under its agent.
    expect(screen.queryByTestId("model-provider-antigravity")).toBeNull();
    const current = screen.getByTestId("model-option-antigravity/gemini-4-carbon-low");
    expect(current.textContent).toContain("Gemini Carbon (Low)");
    expect(current.getAttribute("aria-selected")).toBe("true");
    // KaijiBot's own providers stay an agent away — the way back is a pick among them.
    expect(screen.queryByTestId("model-option-zai/glm-5.3-flash")).toBeNull();
    // The conversation runs there with its session: the models are the page's answer, and no
    // reading is asked for — a probe is for a conversation not on the vendor.
    expect(countFrames("acp.backend.models")).toBe(0);

    fireEvent.click(screen.getByTestId("model-option-antigravity/gemini-4-neon-high"));
    await waitFor(() => expect(lastFrame("acp.session.model")).toBeDefined());
    // The switch is the vendor's session's own (`/acp model` over the gateway), not a patch of
    // the session onto a model of KaijiBot's.
    expect(lastFrame("acp.session.model")!.params).toEqual({
      sessionKey: "agent:main:main",
      model: "gemini-4-neon-high",
    });
    expect(countFrames("sessions.patch")).toBe(0);
    expect(countFrames("chat.send")).toBe(0);
    await respondOk("acp.session.model");
    expect(screen.queryByTestId("model-picker")).toBeNull();

    // A pick the vendor refuses is said inline; the chip keeps the row's model.
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() =>
      expect(screen.getByTestId("model-option-antigravity/gemini-4-neon-high")).toBeDefined(),
    );
    fireEvent.click(screen.getByTestId("model-option-antigravity/gemini-4-carbon-low"));
    await waitFor(() => expect(countFrames("acp.session.model")).toBe(2));
    await respondFailed("acp.session.model", "The agent could not switch the model.");
    await waitFor(() =>
      expect(screen.getByTestId("composer").textContent).toContain("could not switch"),
    );
    expect(screen.getByTestId("composer-model-chip").textContent).toContain(
      "antigravity/gemini-4-carbon-low",
    );
    view.unmount();
  });

  it("a conversation switched to a vendor, before its first message, reads the vendor's models with no session to switch, and a pick sends the command", async () => {
    const view = await boot(false, {
      model: undefined,
      defaultModel: "zai/glm-5.3-flash",
      vendor: {
        conversation: "switched",
        backend: "antigravity",
        current: null,
        models: [],
        reason: "ACP_SESSION_NOT_FOUND",
      },
    });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await answerCatalog([{ provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }], {
      configured: ["zai"],
    });
    expect(screen.getByTestId("model-agent-antigravity").getAttribute("aria-selected")).toBe(
      "true",
    );
    // No session yet: the models are read for this conversation — a probe — not off a session.
    await waitFor(() => expect(lastFrame("acp.backend.models")).toBeDefined());
    expect(lastFrame("acp.backend.models")!.params).toEqual({
      sessionKey: "agent:main:main",
      backend: "antigravity",
    });
    expect(screen.getByTestId("model-backend-loading").textContent).toContain("正在读取");
    await respond("acp.backend.models", {
      ok: true,
      backend: "antigravity",
      current: null,
      models: VENDOR_MODELS,
      source: "probe",
    });
    expect(screen.getByTestId("model-option-antigravity/gemini-4-carbon-low")).toBeDefined();
    // The bot has a model of its own: the way back stands in the picker.
    expect(screen.getByTestId("model-option-default")).toBeDefined();

    fireEvent.click(screen.getByTestId("model-option-antigravity/gemini-4-carbon-low"));
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    // There is no live session for `acp.session.model` to switch: the command starts one, sets
    // the model and keeps the choice with the conversation.
    expect(lastFrame("chat.send")!.params).toMatchObject({
      sessionKey: "agent:main:main",
      message: "/model antigravity/gemini-4-carbon-low",
    });
    expect(countFrames("acp.session.model")).toBe(0);
    expect(countFrames("sessions.patch")).toBe(0);
    expect(screen.queryByTestId("model-picker")).toBeNull();
    view.unmount();
  });

  it("with a vendor registered the picker names it as an agent; opening it reads the account's models without moving the conversation, and a pick sends the /model command", async () => {
    // 「先读后搬」(.goal/SPEC-model-picker-vendor.md): a conversation of the embedded loop can go
    // to the vendor from here. Nothing is asked of the vendor until its agent is opened — the
    // reading may start a vendor process; the conversation moves only on a pick.
    const view = await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    await answerCatalog([{ provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }], {
      configured: ["zai"],
      backends: ["antigravity"],
    });
    expect(screen.getByTestId("model-agent-kaijibot").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("model-agent-antigravity").textContent).toBe("Antigravity");
    expect(screen.getByTestId("model-option-zai/glm-5.3-flash")).toBeDefined();
    expect(countFrames("acp.backend.models")).toBe(0);

    fireEvent.click(screen.getByTestId("model-agent-antigravity"));
    await waitFor(() => expect(lastFrame("acp.backend.models")).toBeDefined());
    expect(lastFrame("acp.backend.models")!.params).toEqual({
      sessionKey: "agent:main:main",
      backend: "antigravity",
    });
    expect(screen.getByTestId("model-backend-loading").textContent).toContain("正在读取");
    await respond("acp.backend.models", {
      ok: true,
      backend: "antigravity",
      current: null,
      models: VENDOR_MODELS,
      source: "probe",
    });
    expect(
      screen.getByTestId("model-option-antigravity/gemini-4-carbon-low").textContent,
    ).toContain("Gemini Carbon (Low)");
    expect(screen.getByTestId("model-backend-move-hint").textContent).toContain("搬到");
    // Reading moved nothing: no switch, no command, no patch.
    expect(countFrames("acp.session.model")).toBe(0);
    expect(countFrames("chat.send")).toBe(0);
    expect(countFrames("sessions.patch")).toBe(0);

    fireEvent.click(screen.getByTestId("model-option-antigravity/gemini-4-carbon-low"));
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    // The move is the command sent in the conversation: the one tested path, whose reply line
    // the next turn's handover excerpt is read against.
    const params = lastFrame("chat.send")!.params as {
      sessionKey: string;
      message: string;
      idempotencyKey: string;
    };
    expect(params.sessionKey).toBe("agent:main:main");
    expect(params.message).toBe("/model antigravity/gemini-4-carbon-low");
    expect(typeof params.idempotencyKey).toBe("string");
    expect(countFrames("sessions.patch")).toBe(0);
    expect(screen.queryByTestId("model-picker")).toBeNull();
    view.unmount();
  });

  it("a vendor that cannot be read says why, with the way on: sign in, install, try again", async () => {
    const view = await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    await answerCatalog([{ provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }], {
      configured: ["zai"],
      backends: ["antigravity"],
    });
    fireEvent.click(screen.getByTestId("model-agent-antigravity"));
    await waitFor(() => expect(lastFrame("acp.backend.models")).toBeDefined());
    await respond("acp.backend.models", {
      ok: false,
      backend: "antigravity",
      models: [],
      reason: "ACP_SESSION_INIT_FAILED",
      message: "Antigravity is not signed in on this machine.",
      doctor: {
        ok: false,
        code: "AGY_SIGN_IN_REQUIRED",
        message: "Antigravity is not signed in on this machine.",
        // As the antigravity plugin reports a signed-out vendor (lab 2027-01-02): the field is
        // its sign-in command, not an install — the way on is the sign-in chip alone.
        installCommand: "agy login",
      },
    });
    const note = screen.getByTestId("model-backend-unavailable");
    expect(note.textContent).toContain("Antigravity 的模型读不出来");
    expect(note.textContent).toContain("not signed in");
    expect(screen.queryByTestId("model-backend-install")).toBeNull();
    expect(screen.queryByTestId(/^model-option-antigravity\//)).toBeNull();
    // The way on is a command in the conversation, as `/acp login` typed would be.
    fireEvent.click(screen.getByTestId("model-backend-sign-in"));
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    expect(lastFrame("chat.send")!.params).toMatchObject({ message: "/acp login" });
    await respondOk("chat.send");

    // A reading is not kept as a failure: opened again, it can be read again.
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    fireEvent.click(screen.getByTestId("model-agent-antigravity"));
    fireEvent.click(screen.getByTestId("model-backend-retry"));
    await waitFor(() => expect(countFrames("acp.backend.models")).toBe(2));
    await respond("acp.backend.models", {
      ok: false,
      backend: "antigravity",
      models: [],
      reason: "ACP_BACKEND_UNAVAILABLE",
      message: "agy is not installed.",
      doctor: { ok: false, message: "Install agy first.", installCommand: "/acp install" },
    });
    expect(screen.queryByTestId("model-backend-sign-in")).toBeNull();
    fireEvent.click(screen.getByTestId("model-backend-install"));
    await waitFor(() => expect(countFrames("chat.send")).toBe(2));
    // The command that says how — the doctor's install sentence is for a person, not a prompt.
    expect(lastFrame("chat.send")!.params).toMatchObject({ message: "/acp install" });
    view.unmount();
  });

  it("on a vendor's agent a pick of KaijiBot's model, and 恢复默认, go back by the command — which releases the vendor's session; a patch would leave it", async () => {
    const view = await boot(false, {
      model: "antigravity/gemini-4-carbon-low",
      defaultModel: "zai/glm-5.4",
      vendor: {
        conversation: "switched",
        backend: "antigravity",
        current: "gemini-4-carbon-low",
        models: VENDOR_MODELS,
      },
    });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await answerCatalog(
      [
        { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
        { provider: "zai", id: "glm-5.4", name: "GLM 5.4" },
      ],
      { configured: ["zai"] },
    );
    fireEvent.click(screen.getByTestId("model-agent-kaijibot"));
    fireEvent.click(screen.getByTestId("model-option-zai/glm-5.3-flash"));
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    expect(lastFrame("chat.send")!.params).toMatchObject({ message: "/model zai/glm-5.3-flash" });
    expect(countFrames("sessions.patch")).toBe(0);
    await respondOk("chat.send");
    expect(screen.queryByTestId("model-picker")).toBeNull();

    // 恢复默认: the bot's default model, by the command — `/model default` is no release.
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(screen.getByTestId("model-agent-kaijibot")).toBeDefined());
    fireEvent.click(screen.getByTestId("model-agent-kaijibot"));
    fireEvent.click(screen.getByTestId("model-option-default"));
    await waitFor(() => expect(countFrames("chat.send")).toBe(2));
    expect(lastFrame("chat.send")!.params).toMatchObject({ message: "/model zai/glm-5.4" });
    view.unmount();
  });

  it("a gateway without the backends method lists no agent row: the picker it always was", async () => {
    const view = await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    await answerCatalog([{ provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }], {
      noBackends: true,
    });
    expect(screen.queryByTestId("model-agent-tabs")).toBeNull();
    expect(screen.getByTestId("model-option-zai/glm-5.3-flash")).toBeDefined();
    view.unmount();
  });

  it("with no favorite saved the picker lists the keyed providers' models, and says where to star", async () => {
    const view = await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    // 1,727 models on a bare install (measured 2026-12-22); 70 stand in here.
    const many = Array.from({ length: 70 }, (_, index) => ({
      provider: `vendor-${index}`,
      id: `model-${index}`,
    }));
    await answerCatalog(
      [
        ...many,
        { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
        { provider: "zai", id: "glm-5.1", name: "GLM 5.1" },
        { provider: "deepseek", id: "deepseek-chat" },
      ],
      { configured: ["zai", "deepseek"] },
    );
    // Only the two providers that hold a key are listed — not 70 vendors nobody can run — and
    // the list says why, with the way to the favorites.
    await waitFor(() => expect(screen.getByTestId("model-option-zai/glm-5.3-flash")).toBeDefined());
    expect(screen.queryByTestId("model-option-vendor-1/model-1")).toBeNull();
    expect(screen.queryByTestId("model-provider-vendor-1")).toBeNull();
    expect(screen.getByTestId("model-picker").textContent).toContain("还没有收藏模型");
    // zai is the provider in use: its models are the ones listed; deepseek is a chip away.
    expect(screen.queryByTestId("model-option-deepseek/deepseek-chat")).toBeNull();
    expect(screen.getByTestId("model-provider-zai").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByTestId("model-provider-deepseek"));
    expect(screen.getByTestId("model-option-deepseek/deepseek-chat")).toBeDefined();
    expect(screen.queryByTestId("model-option-zai/glm-5.3-flash")).toBeNull();
    view.unmount();
  });

  it("with favorites saved the picker lists what the gateway allowed, and cuts nothing itself", async () => {
    const view = await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    // A favorite of a provider that lost its key still comes back from the gateway. The
    // gateway is the one that decides what a session may switch to; the page does not cut.
    await answerCatalog(
      [
        { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
        { provider: "openai", id: "gpt-x", name: "GPT X" },
        { provider: "vendor-9", id: "model-9" },
      ],
      {
        favorites: ["zai/glm-5.3-flash", "openai/gpt-x", "vendor-9/model-9"],
        configured: ["zai"],
      },
    );
    await waitFor(() => expect(screen.getByTestId("model-option-zai/glm-5.3-flash")).toBeDefined());
    expect(screen.getByTestId("model-provider-openai")).toBeDefined();
    expect(screen.getByTestId("model-provider-vendor-9")).toBeDefined();
    expect(screen.getByTestId("model-picker").textContent).toContain("已收藏 3 个");
    expect(screen.queryByTestId("model-picker-go-star")).toBeNull();
    view.unmount();
  });

  it("a provider in use is listed and opened on, whether it holds a key or not", async () => {
    const view = await boot(false, {
      model: "vendor-4/model-4",
      defaultModel: "zai/glm-5.3-flash",
    });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    await answerCatalog(
      [
        { provider: "vendor-4", id: "model-4" },
        { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
      ],
      { configured: ["zai"] },
    );
    await waitFor(() => expect(screen.getByTestId("model-option-vendor-4/model-4")).toBeDefined());
    // zai holds the key and is the bot's default; the session runs on vendor-4, which comes
    // first and is the provider the picker opens on.
    expect(screen.queryByTestId("model-option-zai/glm-5.3-flash")).toBeNull();
    expect(screen.getByTestId("model-provider-vendor-4").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(
      screen.getByTestId("model-provider-tabs").firstElementChild?.getAttribute("data-testid"),
    ).toBe("model-provider-vendor-4");
    view.unmount();
  });

  it("a config the page may not read is no reason to show nothing: the list follows its size", async () => {
    const view = await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    await answerCatalog(
      [
        { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
        { provider: "vendor-1", id: "model-1" },
      ],
      { configured: ["zai"], noConfig: true },
    );
    // Short list, and whether favorites exist is unknown: everything is listed rather than
    // nothing, the way the picker worked before the favorites.
    await waitFor(() => expect(screen.getByTestId("model-option-zai/glm-5.3-flash")).toBeDefined());
    expect(screen.getByTestId("model-provider-vendor-1")).toBeDefined();
    expect(screen.getByTestId("model-picker").textContent).not.toContain("还没有收藏模型");
    view.unmount();
  });

  it("with a single provider there is no chip row, and the way to the favorites opens 系统 › 模型", async () => {
    const view = await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(lastFrame("models.list")).toBeDefined());
    await answerCatalog([{ provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }], {
      configured: ["zai"],
    });
    await waitFor(() => expect(screen.getByTestId("model-picker-go-star")).toBeDefined());
    expect(screen.queryByTestId("model-provider-tabs")).toBeNull();
    expect(screen.getByTestId("model-picker").textContent).toContain("去「系统 › 模型」收藏");
    fireEvent.click(screen.getByTestId("model-picker-go-star"));
    expect(window.location.pathname + window.location.search).toBe("/system?section=models");
    window.history.replaceState(null, "", "/");
    view.unmount();
  });

  it("a refused pick says so and leaves the chip on the session's model", async () => {
    await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-think"));
    fireEvent.click(screen.getByRole("button", { name: "high" }));
    await waitFor(() => expect(lastFrame("sessions.patch")).toBeDefined());
    await respondFailed("sessions.patch", "invalid thinkingLevel");
    await waitFor(() =>
      expect(screen.getByTestId("composer-error").textContent).toContain("invalid thinkingLevel"),
    );
    // The level never reached the session, so the chip does not claim it.
    expect(screen.getByTestId("composer-think").textContent).toContain("auto");
  });

  it("/reset asks first: 清空 clears the context, 取消 keeps the words", async () => {
    await boot(false);
    await typeAndSubmit("/reset");
    // Nothing went out: the question is on the card and the words stay in the box.
    expect(lastFrame("sessions.reset")).toBeUndefined();
    expect(screen.getByTestId("composer-reset-confirm").textContent).toContain(
      "清空这段对话的上下文",
    );
    expect(inputValue()).toBe("/reset");
    // The question takes the keyboard and offers the safe answer first (found live 2026-12-22:
    // it used to leave the focus nowhere, so the Enter after it did nothing at all).
    expect(document.activeElement).toBe(screen.getByTestId("composer-reset-no"));

    fireEvent.click(screen.getByTestId("composer-reset-no"));
    expect(screen.queryByTestId("composer-reset-confirm")).toBeNull();
    expect(lastFrame("sessions.reset")).toBeUndefined();
    expect(inputValue()).toBe("/reset");
    expect(document.activeElement).toBe(screen.getByTestId("composer-input"));

    await typeAndSubmit("/reset");
    fireEvent.click(screen.getByTestId("composer-reset-yes"));
    await waitFor(() => expect(lastFrame("sessions.reset")).toBeDefined());
    expect(lastFrame("sessions.reset")!.params).toEqual({
      key: "agent:main:main",
      reason: "reset",
    });
    await respondOk("sessions.reset");
    await waitFor(() => expect(inputValue()).toBe(""));
    expect(screen.queryByTestId("composer-reset-confirm")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("composer-input"));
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

  it("a local command typed in capitals is still that command", async () => {
    // The lookup used to be exact: `/Reset` missed, and left as chat text (review 2026-12-23).
    await boot(false);
    await typeAndSubmit("/Reset");
    expect(lastFrame("chat.send")).toBeUndefined();
    expect(screen.getByTestId("composer-reset-confirm")).toBeTruthy();
  });

  it("the panel's descriptions follow the page's language", async () => {
    // The table carried Chinese literals only, and the English UI showed Chinese command help.
    await boot(false);
    const input = screen.getByTestId("composer-input");
    fireEvent.change(input, { target: { value: "/exp" } });
    expect(screen.getByRole("option").textContent).toContain("导出这段对话");
    await act(async () => {
      await i18n.setLocale("en");
    });
    expect(screen.getByRole("option").textContent).toContain("Export this conversation");
  });

  it("a refused catalog is asked for again when the chip is opened again", async () => {
    // One refusal used to close the picker for the page's lifetime: the error stayed and
    // nothing asked again (review 2026-12-23).
    await boot(false, { defaultModel: "zai/glm-5.3-flash" });
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(countFrames("models.list")).toBe(1));
    await respondFailed("models.list", "catalog unavailable");
    await waitFor(() =>
      expect(screen.getByTestId("model-picker").textContent).toContain("模型列表加载失败"),
    );
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => expect(countFrames("models.list")).toBe(2));
    await answerCatalog([{ provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }]);
    await waitFor(() => expect(screen.getByTestId("model-option-zai/glm-5.3-flash")).toBeTruthy());
    expect(screen.getByTestId("model-picker").textContent).not.toContain("模型列表加载失败");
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

  // 附件 (chat-parity C7, 2026-12-28): the gateway's `chat.send` takes an image of up to
  // 5,000,000 bytes (src/gateway/server-methods/chat.ts → parseMessageWithAttachments maxBytes)
  // and nothing that is not an image (it drops that without a word). The box says so before the
  // file is read — in words with the file's name and size — instead of sending a doomed request
  // whose refusal would come back as a gateway sentence.
  const fileInput = (view: { container: HTMLElement }) =>
    view.container.querySelector("input[type=file]") as HTMLInputElement;
  const pick = (input: HTMLInputElement, file: File) =>
    fireEvent.change(input, { target: { files: [file] } });
  const errorText = () => screen.getByTestId("composer-error").textContent ?? "";

  it("an image over the gateway's limit is refused with a word, before it is read", async () => {
    const view = await boot();
    pick(
      fileInput(view),
      new File([new Uint8Array(5_000_001)], "大照片.jpg", { type: "image/jpeg" }),
    );
    await waitFor(() => expect(screen.getByTestId("composer-error")).toBeDefined());
    expect(errorText()).toContain("大照片.jpg");
    // Rounded up, so a file just over never reads as "5.0 MB"; and the limit beside it.
    expect(errorText()).toContain("5.1 MB");
    expect(errorText()).toContain("5 MB");
    // Not a send failure: no 「失败：」 in front of it.
    expect(errorText()).not.toContain("失败");
    expect(screen.queryByTestId("composer-attachments")).toBeNull();
  });

  it("an image at the gateway's limit is taken", async () => {
    const view = await boot();
    pick(
      fileInput(view),
      new File([new Uint8Array(5_000_000)], "正好.jpg", { type: "image/jpeg" }),
    );
    await waitFor(() => expect(screen.getByTestId("composer-attachments")).toBeDefined());
    expect(screen.getByTestId("composer-attachments").querySelectorAll("img")).toHaveLength(1);
    expect(screen.queryByTestId("composer-error")).toBeNull();
  });

  it("a file of a kind the gateway does not read is refused with a word too, naming it", async () => {
    // A PDF used to be the example; since 2026-12-29 it is taken as a document.
    const view = await boot();
    pick(fileInput(view), new File(["PK\x03\x04"], "幻灯片.pptx", { type: "" }));
    await waitFor(() => expect(screen.getByTestId("composer-error")).toBeDefined());
    expect(errorText()).toContain("幻灯片.pptx");
    expect(errorText()).toContain("不支持");
    expect(screen.queryByTestId("composer-attachments")).toBeNull();
  });

  it("a PDF is taken as a document, and shows its size", async () => {
    const view = await boot();
    pick(fileInput(view), new File(["%PDF-1.4"], "说明.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(screen.getByTestId("composer-attachments")).toBeDefined());
    const strip = screen.getByTestId("composer-attachments");
    expect(strip.querySelectorAll("img")).toHaveLength(0);
    expect(strip.querySelector(".composer__attachment--document")?.textContent).toContain("8 B");
    expect(screen.queryByTestId("composer-error")).toBeNull();
  });

  // D6: the send-only line covers documents as it does images — a steer or a queued message has
  // no attachments field, so the pick stays and nothing leaves.
  it("a picked document cannot ride a steer or a queued message: said in words, nothing leaves", async () => {
    const view = await boot(true);
    pick(fileInput(view), new File(["%PDF-1.4"], "说明.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(screen.getByTestId("composer-attachments")).toBeDefined());
    await typeAndSubmit("补一句");
    await waitFor(() => expect(screen.getByTestId("composer-error")).toBeDefined());
    expect(errorText()).toContain("附件只能随新消息一起发送");
    expect(countFrames("sessions.steer")).toBe(0);
    expect(countFrames("chat.send")).toBe(0);
    expect(
      screen
        .getByTestId("composer-attachments")
        .querySelectorAll(".composer__attachment--document"),
    ).toHaveLength(1);
    expect(inputValue()).toBe("补一句");
  });

  it("a document over the limit is named with the limit, before it is read", async () => {
    const view = await boot();
    const big = new File(["%PDF-1.4"], "大文件.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 6_281_477 });
    pick(fileInput(view), big);
    await waitFor(() => expect(screen.getByTestId("composer-error")).toBeDefined());
    expect(errorText()).toContain("大文件.pdf");
    expect(errorText()).toContain("6.3 MB");
    expect(errorText()).toContain("附件最大 5 MB");
    expect(screen.queryByTestId("composer-attachments")).toBeNull();
  });

  it("of a mixed pick, the good images are taken and the bad one is named", async () => {
    const view = await boot();
    const input = fileInput(view);
    pick(input, new File([new Uint8Array(6_000_000)], "大照片.jpg", { type: "image/jpeg" }));
    await waitFor(() => expect(screen.getByTestId("composer-error")).toBeDefined());
    pick(input, new File([new Uint8Array(1_000)], "小照片.png", { type: "image/png" }));
    await waitFor(() =>
      expect(screen.getByTestId("composer-attachments").querySelectorAll("img")).toHaveLength(1),
    );
    expect(screen.getByAltText("小照片.png")).toBeDefined();
  });

  // Each image within 5 MB can still be too much together: the gateway's socket takes one frame
  // of up to the `policy.maxPayload` bytes it announced at hello (25 MiB) and closes on a bigger
  // one. In the lab four 5 MB images left as a 26.7 MB frame and came back as 「失败：Error:
  // gateway closed (1009): 」 — no reason, no number (2026-12-28). The send is refused here
  // instead, with the total and the announced limit, and everything stays in the box.
  it("images that are each fine but too much together are kept back at send, with the limit", async () => {
    const view = await boot(false, {}, { maxPayload: 1_000_000 });
    const input = fileInput(view);
    pick(input, new File([new Uint8Array(400_000)], "甲.jpg", { type: "image/jpeg" }));
    pick(input, new File([new Uint8Array(400_000)], "乙.jpg", { type: "image/jpeg" }));
    await waitFor(() =>
      expect(screen.getByTestId("composer-attachments").querySelectorAll("img")).toHaveLength(2),
    );
    await typeAndSubmit("两张图");
    await waitFor(() => expect(screen.getByTestId("composer-error")).toBeDefined());
    // The total rounded up, the limit rounded down — the two must never read as equal here.
    expect(errorText()).toContain("1.1 MB");
    expect(errorText()).toContain("1.0 MB");
    expect(errorText()).not.toContain("失败");
    expect(countFrames("chat.send")).toBe(0);
    expect(screen.getByTestId("composer-attachments").querySelectorAll("img")).toHaveLength(2);
    expect(inputValue()).toBe("两张图");
  });

  it("together within the announced limit, the images go out; with no limit announced, nothing is held back", async () => {
    const view = await boot(false, {}, { maxPayload: 1_200_000 });
    const input = fileInput(view);
    pick(input, new File([new Uint8Array(400_000)], "甲.jpg", { type: "image/jpeg" }));
    pick(input, new File([new Uint8Array(400_000)], "乙.jpg", { type: "image/jpeg" }));
    await waitFor(() =>
      expect(screen.getByTestId("composer-attachments").querySelectorAll("img")).toHaveLength(2),
    );
    await typeAndSubmit("两张图");
    await waitFor(() => expect(countFrames("chat.send")).toBe(1));
    expect(screen.queryByTestId("composer-error")).toBeNull();

    // The connection is the app's, not the composer's: it outlives the unmount, so the older
    // gateway's hello needs the old one stopped first.
    cleanup();
    getGatewayConnection().stop();
    const older = await boot();
    const olderInput = fileInput(older);
    for (const name of ["甲.jpg", "乙.jpg", "丙.jpg", "丁.jpg"]) {
      pick(olderInput, new File([new Uint8Array(400_000)], name, { type: "image/jpeg" }));
    }
    await waitFor(() =>
      expect(screen.getByTestId("composer-attachments").querySelectorAll("img")).toHaveLength(4),
    );
    await typeAndSubmit("四张图");
    await waitFor(() => expect(countFrames("chat.send")).toBe(1));
    expect(screen.queryByTestId("composer-error")).toBeNull();
  });
});

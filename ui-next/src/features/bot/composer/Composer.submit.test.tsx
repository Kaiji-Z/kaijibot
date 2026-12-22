// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configureGatewayConnection,
  getGatewayConnection,
} from "../../../app/gateway-connection.ts";
import { i18n } from "../../../i18n/index.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { installFakeStorage } from "../../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../../test-fixtures/fake-websocket.ts";
import { Composer, type SubmitInfo, type SubmitPhase } from "./Composer.tsx";

// Spec §14.5 发出即显示: a message is on the timeline from the moment it leaves. The composer
// tells the page as the send goes — `sending` before the request, `sent` with the run the
// gateway started, `failed` when the gateway did not take the message (the words come back to
// the box). A steer joins the turn in progress: its words go out the same way, as a steer.

let sockets: InstalledFakeWebSocket;
/** A fresh instance per test: the composer keeps its draft in the stores (spec §14.4). */
let stores: ReturnType<typeof createAppStores>;

type Sent = Array<[SubmitPhase, SubmitInfo]>;

function lastFrame(method: string): { id?: string; params?: Record<string, unknown> } | undefined {
  return sockets
    .last()
    .sentFrames()
    .filter((frame) => (frame as { method?: string }).method === method)
    .at(-1) as { id?: string; params?: Record<string, unknown> } | undefined;
}

/** Answers the newest `method` request; lets the client route the reply first. */
async function answer(
  method: string,
  reply: { ok: true; payload?: unknown } | { ok: false; message: string },
) {
  await waitFor(() => expect(lastFrame(method)).toBeDefined());
  const frame = lastFrame(method)!;
  sockets.last().receive(
    reply.ok
      ? { type: "res", id: frame.id, ok: true, payload: reply.payload ?? {} }
      : {
          type: "res",
          id: frame.id,
          ok: false,
          error: { code: "NOT_FOUND", message: reply.message },
        },
  );
  await act(async () => {});
}

async function boot(
  options: { running?: boolean; onSubmit?: (phase: SubmitPhase, info: SubmitInfo) => void } = {},
) {
  render(
    <StoresProvider value={stores}>
      <Composer
        sessionKey="agent:main:main"
        botName="main"
        running={options.running ?? false}
        model="zai/glm-5.3-flash"
        thinkingLevel="auto"
        onSend={() => {}}
        onSubmit={options.onSubmit}
        onNewTopic={() => {}}
      />
    </StoresProvider>,
  );
  // The composer's effect starts the connection; complete challenge → connect → hello, the
  // same handshake Composer.test.tsx drives, so requests are accepted.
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
}

async function typeAndSubmit(text: string) {
  const input = screen.getByTestId("composer-input");
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest("form")!);
  await act(async () => {});
}

const boxText = () => (screen.getByTestId("composer-input") as HTMLTextAreaElement).value;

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
});

describe("Composer onSubmit (spec §14.5 发出即显示)", () => {
  it("send: `sending` goes out before the request, the box empties at once, `sent` names the run", async () => {
    const sent: Sent = [];
    await boot({ onSubmit: (phase, info) => sent.push([phase, info]) });
    await typeAndSubmit("你好");
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    expect(sent).toHaveLength(1);
    const [phase, info] = sent[0]!;
    expect(phase).toBe("sending");
    expect(info).toMatchObject({ text: "你好", runId: null, steer: false });
    // This send's own id is the request's idempotency key — one id for the message all the way.
    expect(info.sendId).toMatch(/^ui-/);
    expect(lastFrame("chat.send")!.params).toMatchObject({
      sessionKey: "agent:main:main",
      message: "你好",
      idempotencyKey: info.sendId,
    });
    expect(boxText()).toBe("");

    // The gateway's answer (live 2026-12-21: `{ runId, status: "started" }`).
    await answer("chat.send", { ok: true, payload: { runId: "run-7", status: "started" } });
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]![0]).toBe("sent");
    expect(sent[1]![1]).toMatchObject({ text: "你好", sendId: info.sendId, runId: "run-7" });
    expect(boxText()).toBe("");
  });

  it("an answer that names no run: `sent` carries the send's own id", async () => {
    const sent: Sent = [];
    await boot({ onSubmit: (phase, info) => sent.push([phase, info]) });
    await typeAndSubmit("你好");
    await answer("chat.send", { ok: true });
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]![0]).toBe("sent");
    expect(sent[1]![1].runId).toBe(sent[0]![1].sendId);
  });

  it("a refused send: `failed`, the words come back to the box, the error shows", async () => {
    const sent: Sent = [];
    await boot({ onSubmit: (phase, info) => sent.push([phase, info]) });
    await typeAndSubmit("你好");
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    expect(boxText()).toBe("");
    await answer("chat.send", { ok: false, message: "session is busy" });
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]![0]).toBe("failed");
    expect(sent[1]![1]).toMatchObject({ text: "你好", runId: null, steer: false });
    expect(boxText()).toBe("你好");
    expect(screen.getByTestId("composer-error").textContent).toContain("session is busy");
  });

  it("a steer is announced too, as a steer; the request names no run", async () => {
    const sent: Sent = [];
    await boot({ running: true, onSubmit: (phase, info) => sent.push([phase, info]) });
    await typeAndSubmit("换一个方向");
    await waitFor(() => expect(lastFrame("sessions.steer")).toBeDefined());
    expect(sent).toHaveLength(1);
    expect(sent[0]![0]).toBe("sending");
    expect(sent[0]![1]).toMatchObject({ text: "换一个方向", steer: true, runId: null });
    expect(boxText()).toBe("");
    await answer("sessions.steer", { ok: true });
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]![0]).toBe("sent");
    expect(sent[1]![1]).toMatchObject({ steer: true, runId: null });
  });

  it("a queued message is announced as a turn that names no run yet", async () => {
    const sent: Sent = [];
    await boot({ running: true, onSubmit: (phase, info) => sent.push([phase, info]) });
    fireEvent.click(screen.getByRole("button", { name: "排队" }));
    await typeAndSubmit("先别发，排着");
    await answer("sessions.send", { ok: true });
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map(([phase]) => phase)).toEqual(["sending", "sent"]);
    expect(sent[1]![1]).toMatchObject({ text: "先别发，排着", steer: false, runId: null });
  });

  it("without a listener the box keeps the words until the gateway takes them", async () => {
    await boot();
    await typeAndSubmit("你好");
    await waitFor(() => expect(lastFrame("chat.send")).toBeDefined());
    expect(boxText()).toBe("你好");
    await answer("chat.send", { ok: true, payload: { runId: "run-7" } });
    await waitFor(() => expect(boxText()).toBe(""));
  });

  it("a refused steer puts the words back too", async () => {
    const sent: Sent = [];
    await boot({ running: true, onSubmit: (phase, info) => sent.push([phase, info]) });
    await typeAndSubmit("换一个方向");
    await answer("sessions.steer", { ok: false, message: "no run to join" });
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]![0]).toBe("failed");
    expect(boxText()).toBe("换一个方向");
  });
});

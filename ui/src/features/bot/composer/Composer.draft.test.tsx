// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureGatewayConnection,
  getGatewayConnection,
} from "../../../app/gateway-connection.ts";
import { i18n } from "../../../i18n/index.ts";
import { draftOf } from "../../../state/draftStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { installFakeStorage } from "../../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../../test-fixtures/fake-websocket.ts";
import { Composer, type SubmitInfo, type SubmitPhase } from "./Composer.tsx";

// Spec §14.4: what is in hand belongs to the conversation it was typed in. The box used to
// hold one text for every conversation a visit went through — half a message written to one
// bot was sent to the next one the page opened; its send mode and its error went with it.

const MAIN = "agent:main:main";
const WRITER = "agent:writer:main";

let sockets: InstalledFakeWebSocket;
let stores: ReturnType<typeof createAppStores>;

type Options = {
  running?: boolean;
  /** The session row's level, as the page hands it down. */
  thinkingLevel?: string;
  onSubmit?: (phase: SubmitPhase, info: SubmitInfo) => void;
};

function page(sessionKey: string, options: Options = {}) {
  return (
    <StoresProvider value={stores}>
      <Composer
        sessionKey={sessionKey}
        botName={sessionKey}
        running={options.running ?? false}
        thinkingLevel={options.thinkingLevel ?? "auto"}
        onSend={() => {}}
        onSubmit={options.onSubmit}
        onNewTopic={() => {}}
      />
    </StoresProvider>
  );
}

function box(): HTMLTextAreaElement {
  return screen.getByTestId("composer-input") as HTMLTextAreaElement;
}

function type(text: string): void {
  fireEvent.change(box(), { target: { value: text } });
}

function lastFrame(method: string): { id?: string } | undefined {
  return sockets
    .last()
    .sentFrames()
    .filter((frame) => (frame as { method?: string }).method === method)
    .at(-1) as { id?: string } | undefined;
}

/** Answers the newest `method` request; lets the client route the reply first. */
async function answer(method: string, ok: boolean): Promise<void> {
  await waitFor(() => expect(lastFrame(method)).toBeDefined());
  const frame = lastFrame(method)!;
  sockets
    .last()
    .receive(
      ok
        ? { type: "res", id: frame.id, ok: true, payload: {} }
        : { type: "res", id: frame.id, ok: false, error: { code: "FAILED", message: "no" } },
    );
  await act(async () => {});
}

/** The handshake the other composer tests drive, so requests are accepted. */
async function connect(): Promise<void> {
  const socket = sockets.last();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => expect(lastFrame("connect")).toBeDefined());
  socket.receive({
    type: "res",
    id: lastFrame("connect")!.id,
    ok: true,
    payload: {
      type: "hello-ok",
      protocol: 3,
      server: { version: "t" },
      features: { methods: [], events: [] },
    },
  });
}

async function submit(): Promise<void> {
  fireEvent.submit(box().closest("form")!);
  await act(async () => {});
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

describe("the composer's draft belongs to its conversation (spec §14.4)", () => {
  it("a text typed for one conversation is in no other box, and is there on the way back", () => {
    const view = render(page(MAIN));
    type("written to main");
    view.rerender(page(WRITER));
    expect(box().value).toBe("");
    type("written to writer");
    view.rerender(page(MAIN));
    expect(box().value).toBe("written to main");
    view.rerender(page(WRITER));
    expect(box().value).toBe("written to writer");
  });

  it("the send mode is kept per conversation", () => {
    const running = { running: true };
    const view = render(page(MAIN, running));
    // The send button wears the mode's word too; the chip is the one that can be pressed.
    fireEvent.click(screen.getByRole("button", { name: "排队", pressed: false }));
    view.rerender(page(WRITER, running));
    expect(screen.getByRole("button", { name: "排队", pressed: false })).toBeTruthy();
    view.rerender(page(MAIN, running));
    expect(screen.getByRole("button", { name: "排队", pressed: true })).toBeTruthy();
  });

  it("the thinking level picked in one box is that conversation's — the session row carries it", async () => {
    // 2026-12-22: the box no longer keeps a copy of the pick. The gateway holds the level on the
    // session and says so through `sessions.changed`; the page hands the row down. What was
    // picked for main is therefore main's alone, and a box that was never picked shows its own.
    const view = render(page(MAIN));
    await connect();
    fireEvent.click(screen.getByTestId("composer-think"));
    fireEvent.click(screen.getByRole("button", { name: "high" }));
    await waitFor(() =>
      expect(
        sockets
          .last()
          .sentFrames()
          .some((frame) => (frame as { method?: string }).method === "sessions.patch"),
      ).toBe(true),
    );
    const patch = sockets
      .last()
      .sentFrames()
      .find((frame) => (frame as { method?: string }).method === "sessions.patch") as {
      params?: Record<string, unknown>;
    };
    expect(patch.params).toEqual({ key: MAIN, thinkingLevel: "high" });
    await answer("sessions.patch", true);
    view.rerender(page(MAIN, { thinkingLevel: "high" }));
    expect(screen.getByTestId("composer-think").textContent).toContain("high");
    view.rerender(page(WRITER));
    expect(screen.getByTestId("composer-think").textContent).toContain("auto");
    view.rerender(page(MAIN, { thinkingLevel: "high" }));
    expect(screen.getByTestId("composer-think").textContent).toContain("high");
  });

  it("a send that lands after the page moved on empties the box it left, not the open one", async () => {
    const view = render(page(MAIN));
    await connect();
    type("on its way");
    await submit();
    view.rerender(page(WRITER));
    type("typed in writer");
    await answer("chat.send", true);
    expect(draftOf(stores.drafts.getState(), MAIN).text).toBe("");
    expect(box().value).toBe("typed in writer");
    view.rerender(page(MAIN));
    expect(box().value).toBe("");
  });

  it("a refused send puts the words back in the box they left, not in the open one", async () => {
    const view = render(page(MAIN, { onSubmit: () => {} }));
    await connect();
    type("on its way");
    await submit();
    view.rerender(page(WRITER, { onSubmit: () => {} }));
    type("typed in writer");
    await answer("chat.send", false);
    expect(draftOf(stores.drafts.getState(), MAIN).text).toBe("on its way");
    expect(box().value).toBe("typed in writer");
  });

  it("an error shown in one conversation is not standing in the next", async () => {
    const view = render(page(MAIN));
    await connect();
    type("refused");
    await submit();
    await answer("chat.send", false);
    expect(screen.getByTestId("composer-error")).toBeTruthy();
    view.rerender(page(WRITER));
    expect(screen.queryByTestId("composer-error")).toBeNull();
  });
});

// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { buildApiAttachments } from "./attachments.ts";
import { Composer } from "./Composer.tsx";

// T2.5: picking an image puts `attachments` into chat.send (the old UI's shape:
// [{type:"image", mimeType, content}]); attach/mic buttons sit left of the input.

let sockets: InstalledFakeWebSocket;
/** A fresh instance per test: the composer keeps its draft in the stores (spec §14.4). */
let stores: ReturnType<typeof createAppStores>;

async function handshake() {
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
  await act(async () => {});
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  stores = createAppStores();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
  render(
    <StoresProvider value={stores}>
      <Composer
        sessionKey="agent:main:main"
        botName="main"
        running={false}
        model={undefined}
        thinkingLevel="auto"
        onSend={() => {}}
        onNewTopic={() => {}}
      />
    </StoresProvider>,
  );
  await handshake();
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

describe("Composer attachments", () => {
  it("an image file rides chat.send as an attachments array", async () => {
    const input = screen.getByTestId("composer-input");
    const attach = screen.getByTestId("composer-attach");
    const fileInput = attach.parentElement?.querySelector("input[type='file']") as HTMLInputElement;
    expect(fileInput).toBeDefined();
    const file = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    // jsdom + React 19: inject  directly (the fireEvent shim is unreliable here).
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fireEvent.change(fileInput);
    // FileReader resolves a task later; wait for the preview chips.
    await waitFor(() => expect(screen.getByTestId("composer-attachments")).toBeDefined());
    fireEvent.change(input, { target: { value: "看看这张图" } });
    fireEvent.submit(input.closest("form")!);
    await act(async () => {});
    const sent = sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === "chat.send")
      .at(-1) as { params?: Record<string, unknown> } | undefined;
    expect(sent).toBeDefined();
    const attachments = sent!.params!.attachments as Array<Record<string, string>>;
    expect(attachments).toHaveLength(1);
    expect(attachments[0]?.type).toBe("image");
    expect(attachments[0]?.mimeType).toBe("image/png");
    expect(attachments[0]?.content?.length).toBeGreaterThan(0);
    // The preview chips clear when the gateway answers (the send promise is still pending here).
  });

  it("a pass-through command carries the picked image too, and the remove button is named", async () => {
    // The slash branch used to leave before the attachments were read, and its send cleared the
    // picker: the image vanished without a word. The remove button's name was English in both
    // languages (review 2026-12-23).
    const input = screen.getByTestId("composer-input");
    const attach = screen.getByTestId("composer-attach");
    const fileInput = attach.parentElement?.querySelector("input[type='file']") as HTMLInputElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" });
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fireEvent.change(fileInput);
    await waitFor(() => expect(screen.getByTestId("composer-attachments")).toBeDefined());
    expect(screen.getByRole("button", { name: "移除 shot.png" })).toBeDefined();
    fireEvent.change(input, { target: { value: "/btw 这张图里是什么" } });
    fireEvent.submit(input.closest("form")!);
    await act(async () => {});
    const sent = sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === "chat.send")
      .at(-1) as { params?: Record<string, unknown> } | undefined;
    expect(sent!.params!.message).toBe("/btw 这张图里是什么");
    expect(sent!.params!.attachments).toHaveLength(1);
  });

  it("the attach and mic buttons sit left of the input with names for the 48px hit area", () => {
    const row = screen.getByTestId("composer-input").closest(".composer__input-row")!;
    const children = [...row.children].map(
      (child) => child.tagName + (child.getAttribute("data-testid") ?? ""),
    );
    expect(children.indexOf("BUTTON")).toBeLessThan(
      children.findIndex((entry) => entry.startsWith("TEXTAREA")),
    );
    expect(screen.getByLabelText("添加图片")).toBeDefined();
    expect(screen.getByLabelText("语音输入")).toBeDefined();
  });
});

describe("buildApiAttachments", () => {
  it("passes the base64 through and drops unreadable entries; empty stays undefined", () => {
    expect(buildApiAttachments([])).toBeUndefined();
    const out = buildApiAttachments([
      { id: "a", name: "x.png", dataUrl: "data:image/png;base64,AAAA" },
    ]);
    expect(out).toEqual([{ type: "image", mimeType: "image/png", content: "AAAA" }]);
    expect(
      buildApiAttachments([{ id: "b", name: "bad", dataUrl: "not-a-data-url" }]),
    ).toBeUndefined();
  });
});

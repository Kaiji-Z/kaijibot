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
import {
  attachmentProblem,
  buildApiAttachments,
  sizeLabel,
  type Attachment,
} from "./attachments.ts";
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

  // Documents as attachments (D5 of .goal/SPEC-docs-attachments.md, 2026-12-29): a text file,
  // Markdown, PDF, Word or Excel goes out as `{type: "document", mimeType, fileName, content}`
  // and the gateway reads its text. In the strip it is a block — a file icon, its name, its size —
  // never a picture; a browser gives `.md` no type at all, so the name decides.
  it("a document rides chat.send as a document item with its name, and shows as a block", async () => {
    const input = screen.getByTestId("composer-input");
    const attach = screen.getByTestId("composer-attach");
    const fileInput = attach.parentElement?.querySelector("input[type='file']") as HTMLInputElement;
    expect(fileInput.accept).toContain(".md");
    expect(fileInput.accept).toContain(".docx");
    expect(fileInput.accept).toContain(".xlsx");
    expect(fileInput.accept).toContain("image/*");
    const words = "# 计划\n- 第一项\n";
    const encoded = new TextEncoder().encode(words);
    const bytes = encoded.length;
    const file = new File([words], "计划.md", { type: "" });
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    fireEvent.change(fileInput);
    await waitFor(() => expect(screen.getByTestId("composer-attachments")).toBeDefined());
    const strip = screen.getByTestId("composer-attachments");
    expect(strip.querySelectorAll("img")).toHaveLength(0);
    const block = strip.querySelector(".composer__attachment--document");
    expect(block).not.toBeNull();
    expect(block!.textContent).toContain("计划.md");
    expect(block!.textContent).toContain(`${bytes} B`);
    expect(screen.getByRole("button", { name: "移除 计划.md" })).toBeDefined();
    fireEvent.change(input, { target: { value: "帮我看看这份" } });
    fireEvent.submit(input.closest("form")!);
    await act(async () => {});
    const sent = sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === "chat.send")
      .at(-1) as { params?: Record<string, unknown> } | undefined;
    expect(sent!.params!.attachments).toEqual([
      {
        type: "document",
        mimeType: "text/markdown",
        fileName: "计划.md",
        content: btoa(String.fromCharCode(...encoded)),
      },
    ]);
  });

  it("the remove key takes a document back out, and an image beside it stays", async () => {
    const fileInput = screen
      .getByTestId("composer-attach")
      .parentElement?.querySelector("input[type='file']") as HTMLInputElement;
    Object.defineProperty(fileInput, "files", {
      value: [
        new File([new Uint8Array([137, 80, 78, 71])], "dot.png", { type: "image/png" }),
        new File(["%PDF-1.4"], "报告.pdf", { type: "application/pdf" }),
      ],
      configurable: true,
    });
    fireEvent.change(fileInput);
    await waitFor(() =>
      expect(screen.getByTestId("composer-attachments").children).toHaveLength(2),
    );
    const strip = screen.getByTestId("composer-attachments");
    expect(strip.querySelectorAll("img")).toHaveLength(1);
    expect(strip.querySelectorAll(".composer__attachment--document")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "移除 报告.pdf" }));
    await waitFor(() =>
      expect(screen.getByTestId("composer-attachments").children).toHaveLength(1),
    );
    expect(screen.getByAltText("dot.png")).toBeDefined();
    expect(screen.queryByRole("button", { name: "移除 报告.pdf" })).toBeNull();
  });

  it("the attach and mic buttons sit left of the input with names for the 48px hit area", () => {
    const row = screen.getByTestId("composer-input").closest(".composer__input-row")!;
    const children = [...row.children].map(
      (child) => child.tagName + (child.getAttribute("data-testid") ?? ""),
    );
    expect(children.indexOf("BUTTON")).toBeLessThan(
      children.findIndex((entry) => entry.startsWith("TEXTAREA")),
    );
    expect(screen.getByLabelText("添加附件")).toBeDefined();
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

  it("a document item carries its name, and its mime as the picker worked it out", () => {
    const document: Attachment = {
      id: "d",
      name: "表.xlsx",
      kind: "document",
      size: 3,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      dataUrl: "data:;base64,QUJD",
    };
    expect(buildApiAttachments([document])).toEqual([
      {
        type: "document",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileName: "表.xlsx",
        content: "QUJD",
      },
    ]);
  });

  it("what a pick may be: images, and documents by type or by name", () => {
    const pick = (name: string, type: string) => new File(["x"], name, { type });
    expect(attachmentProblem(pick("计划.md", ""))).toBeNull();
    expect(attachmentProblem(pick("notes.txt", "text/plain"))).toBeNull();
    expect(attachmentProblem(pick("报告.pdf", "application/pdf"))).toBeNull();
    expect(attachmentProblem(pick("方案.docx", ""))).toBeNull();
    expect(attachmentProblem(pick("表.xlsx", ""))).toBeNull();
    expect(attachmentProblem(pick("shot.png", "image/png"))).toBeNull();
    expect(attachmentProblem(pick("slides.pptx", ""))).toBe("unsupported");
    expect(attachmentProblem(pick("run.exe", ""))).toBe("unsupported");
    // A type by itself is not enough when the name says another kind of file.
    expect(attachmentProblem(pick("x.zip", "text/plain"))).toBe("unsupported");
    // Over the limit, whatever it is; the limit is the same for a document.
    const big = pick("big.pdf", "application/pdf");
    Object.defineProperty(big, "size", { value: 5_000_001 });
    expect(attachmentProblem(big)).toBe("too-large");
    expect(sizeLabel(0)).toBe("0 B");
    expect(sizeLabel(14)).toBe("14 B");
    expect(sizeLabel(1_024)).toBe("1.0 KB");
    expect(sizeLabel(1_536)).toBe("1.5 KB");
    expect(sizeLabel(1_048_576)).toBe("1.0 MB");
    expect(sizeLabel(5_000_000)).toBe("4.8 MB");
  });
});

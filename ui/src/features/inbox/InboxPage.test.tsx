// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSelectorColumn } from "../../app/breakpoints.ts";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { useLayout } from "../../app/useLayout.ts";
import type { AttentionItem } from "../../domain/types.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import { i18n } from "../../i18n/index.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { InboxNav } from "./InboxNav.tsx";
import { InboxPage } from "./InboxPage.tsx";

// Spec §5.5 structure: “等你处理” with must-handle first, “已处理” folded by default, ack-all
// limited to notices, and the attention.changed `acknowledged` reason moving a card out of the
// open group (the R10b rule: the ack result AND the event both update the list).
//
// R38 (spec §14.3, §14.7): the page is rendered the way the shell shows it — from 960 px its
// selector column stands beside it and carries the fold of “已处理” (the same test id); on the
// phone the page carries it itself. The assertions are the ones they were.

/** The page as the shell lays it out: the selector column where the layout has one. */
function InboxFixture() {
  const layout = useLayout();
  return (
    <>
      {hasSelectorColumn(layout) ? <InboxNav /> : null}
      <InboxPage />
    </>
  );
}

const HELLO = {
  type: "hello-ok" as const,
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

let itemSeq = 0;

function item(id: string, kind: string, status: "open" | "acknowledged" = "open"): AttentionItem {
  itemSeq += 1;
  return {
    id,
    kind: kind as AttentionItem["kind"],
    status,
    // Distinct timestamps: the sort is createdAt-desc within a group, ties keep insertion
    // order, and the ordering test wants a deterministic sequence.
    createdAt: Date.now() - 60_000 + itemSeq * 1000,
    updatedAt: Date.now() - 60_000 + itemSeq * 1000,
    detail: {},
  };
}

let sockets: InstalledFakeWebSocket;
let stores: AppStores;
let ackCalls: Array<{ id: string }>;

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
  ackCalls = [];
});

/** Answers the singleton's connect (the request gate opens only after a real hello) and
 * records every attention.ack. Set on the socket INSTANCE — new sockets don't inherit hooks. */
function wireSocketResponder() {
  const socket = sockets.last();
  socket.onSend = (raw: string) => {
    const frame = JSON.parse(raw) as { type?: string; id?: string; method?: string };
    if (frame.type === "req" && frame.method === "connect") {
      socket.receive({
        type: "res",
        id: frame.id ?? "",
        ok: true,
        payload: {
          type: "hello-ok",
          protocol: 3,
          server: { version: "test" },
          features: { methods: [], events: [] },
        },
      });
    }
    if (frame.type === "req" && frame.method === "attention.ack") {
      ackCalls.push({ id: (frame as { params?: { id?: string } }).params?.id ?? "" });
      socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: { ok: true } });
    }
  };
}

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

/** Renders the page and drives the connection to hello-ok: the request gate (R10b) only opens
 * after the singleton has processed a real hello, so the test waits for the connect frame —
 * the onSend responder answers it — and flushes before returning. */
async function boot() {
  const view = render(
    <StoresProvider value={stores}>
      <InboxFixture />
    </StoresProvider>,
  );
  const socket = sockets.last();
  wireSocketResponder();
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(socket.sentFrames().some((frame) => frame.method === "connect")).toBe(true);
  });
  await act(async () => {});
  return view;
}

function seed(items: AttentionItem[]) {
  act(() => {
    stores.attention.setState(() => ({ items, loaded: true }));
  });
  act(() => {
    useConnectionStore.getState().connected(HELLO);
  });
}

describe("InboxPage", () => {
  it("empty state when nothing needs you", async () => {
    seed([]);
    await boot();
    expect(screen.getByTestId("inbox-empty").textContent).toBe("Nothing needs you right now.");
  });

  it("open group puts must-handle first; run.error is a notice with ack-all available", async () => {
    seed([
      item("run.error:r1", "run.error"),
      item("pairing:device:d1", "pairing"),
      item("approval.exec:ap1", "approval.exec"),
    ]);
    await boot();
    const group = screen.getByTestId("inbox-open");
    const kinds = Array.from(group.children).map((card) => (card as HTMLElement).dataset.kind);
    // N1 (.goal/SPEC-needs-you-activity.md §3): a failed run waits for no decision, so it
    // stands in its own group below the decisions instead of among them.
    expect(kinds).toEqual(["approval.exec", "pairing"]);
    const errorKinds = Array.from(
      screen.getByTestId("inbox-errors").querySelectorAll("[data-testid='attention-card']"),
    ).map((card) => (card as HTMLElement).dataset.kind);
    expect(errorKinds).toEqual(["run.error"]);
    expect(screen.getByTestId("inbox-ack-all")).toBeDefined();
  });

  it("completion notices fold under 今天完成 and each one carries 知道了 (N1)", async () => {
    seed([item("run.done:r2", "run.done"), item("approval.exec:ap1", "approval.exec")]);
    await boot();
    expect(screen.queryByTestId("inbox-completed-list")).toBeNull();
    const kinds = Array.from(screen.getByTestId("inbox-open").children).map(
      (card) => (card as HTMLElement).dataset.kind,
    );
    expect(kinds).toEqual(["approval.exec"]);
    const toggle = screen.getByTestId("inbox-completed-toggle");
    expect(toggle.textContent).toBe(i18n.t("inbox.showCompleted", { count: "1" }));
    fireEvent.click(toggle);
    const list = screen.getByTestId("inbox-completed-list");
    expect(list.children.length).toBe(1);
    const ack = list.querySelector("[data-testid='attention-ack']") as HTMLElement | null;
    expect(ack?.textContent).toBe(i18n.t("card.gotIt"));
    fireEvent.click(ack as HTMLElement);
    await waitFor(() => {
      expect(ackCalls).toContainEqual({ id: "run.done:r2" });
    });
  });

  it("only errors: no decisions group, and the errors group names its count (N1)", async () => {
    seed([item("run.error:r1", "run.error"), item("run.error:r2", "run.error")]);
    await boot();
    expect(screen.queryByTestId("inbox-open")).toBeNull();
    expect(screen.getByTestId("inbox-errors-title").textContent).toBe(
      i18n.t("inbox.groupErrors", { count: "2" }),
    );
    expect(
      screen.getByTestId("inbox-errors").querySelectorAll("[data-testid='attention-card']").length,
    ).toBe(2);
  });

  it("done group is folded until the toggle opens it", async () => {
    seed([item("run.error:r1", "run.error"), item("run.error:r0", "run.error", "acknowledged")]);
    await boot();
    expect(screen.queryByTestId("inbox-done-list")).toBeNull();
    fireEvent.click(screen.getByTestId("inbox-done-toggle"));
    expect(screen.getByTestId("inbox-done-list").children.length).toBe(1);
  });

  it("ack-all acks every open notice and nothing else", async () => {
    seed([
      item("run.error:r1", "run.error"),
      item("run.done:r2", "run.done"),
      item("approval.exec:ap1", "approval.exec"),
    ]);
    await boot();
    fireEvent.click(screen.getByTestId("inbox-ack-all"));
    await waitFor(() => {
      // Surface the inline failure too, so a rejected request shows here instead of hanging.
      const alert = screen.queryByRole("alert");
      const note = alert === null ? "no acks yet" : "ack failed: ".concat(alert.textContent ?? "");
      expect(ackCalls.length, note).toBe(2);
    });
    expect(ackCalls.slice().toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "run.done:r2" },
      { id: "run.error:r1" },
    ]);
  });

  it("an attention.changed acknowledged event moves the card out of its group", async () => {
    seed([item("run.error:r1", "run.error")]);
    await boot();
    // N1: a failed run stands in the errors group, not among the decisions.
    expect(
      screen.getByTestId("inbox-errors").querySelectorAll("[data-testid='attention-card']").length,
    ).toBe(1);
    const frame: GatewayFrame = {
      type: "event",
      event: "attention.changed",
      payload: {
        reason: "acknowledged",
        item: { ...item("run.error:r1", "run.error"), status: "acknowledged" },
      },
    };
    act(() => {
      stores.dispatch(frame);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("inbox-errors")).toBeNull();
    });
    fireEvent.click(screen.getByTestId("inbox-done-toggle"));
    expect(screen.getByTestId("inbox-done-list").children.length).toBe(1);
  });

  it("a deep-linked card is scrolled to once; later attention events leave the reader where they are", async () => {
    // The scroll effect ran again on every attention change, so each new event (an approval
    // elsewhere, an ack from another tab) pulled the reader back to the card (review 2026-12-23).
    seed([item("approval.exec:ap1", "approval.exec"), item("approval.exec:ap2", "approval.exec")]);
    await boot();
    act(() => {
      appRouter.navigate("inbox", { item: "approval.exec:ap2" });
    });
    const card = document.getElementById("attention-approval.exec:ap2");
    expect(card).not.toBeNull();
    // jsdom has no scrolling: the card itself is asked, and the test counts the asks.
    const scroll = vi.fn();
    (card as HTMLElement).scrollIntoView = scroll;
    await waitFor(() => {
      expect(scroll).toHaveBeenCalledTimes(1);
    });
    expect(scroll.mock.calls[0]?.[0]).toEqual({ block: "center", behavior: "smooth" });

    const event: GatewayFrame = {
      type: "event",
      event: "attention.changed",
      payload: { reason: "added", item: item("run.error:r9", "run.error") },
    };
    act(() => {
      stores.dispatch(event);
    });
    // Well past the 150 ms the scroll waits for the card.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    // N1: the failed run that arrived stands in the errors group; the decisions stay two.
    expect(screen.getByTestId("inbox-open").children.length).toBe(2);
    expect(
      screen.getByTestId("inbox-errors").querySelectorAll("[data-testid='attention-card']").length,
    ).toBe(1);
    expect(scroll).toHaveBeenCalledTimes(1);

    // Picked again later (another notification tapped), it is looked for again.
    act(() => {
      appRouter.navigate("inbox", {});
    });
    act(() => {
      appRouter.navigate("inbox", { item: "approval.exec:ap2" });
    });
    await waitFor(() => {
      expect(scroll).toHaveBeenCalledTimes(2);
    });
  });

  // Last on purpose: it leaves the address naming a completion, and no later test may inherit it.
  it("a deep-linked completion notice opens 今天完成 and counts as seen (N1)", async () => {
    seed([item("run.done:r2", "run.done")]);
    await boot();
    act(() => {
      appRouter.navigate("inbox", { item: "run.done:r2" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("inbox-completed-list")).toBeTruthy();
    });
    expect(document.getElementById("attention-run.done:r2")).not.toBeNull();
    await waitFor(() => {
      expect(ackCalls).toContainEqual({ id: "run.done:r2" });
    });
  });
});

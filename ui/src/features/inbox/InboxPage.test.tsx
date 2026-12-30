// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasSelectorColumn } from "../../app/breakpoints.ts";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { ShellContext } from "../../app/shell-context.tsx";
import { useLayout } from "../../app/useLayout.ts";
import type { AttentionItem } from "../../domain/types.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import { i18n } from "../../i18n/index.ts";
import { useConnectionStore } from "../../state/connectionStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import { installFakeLayoutMedia } from "../../test-fixtures/fake-match-media.ts";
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

/** The gateway as the tests see it: it has the list (a gateway without it is N4's 不支持). */
const METHODS = ["attention.list"];
const HELLO = {
  type: "hello-ok" as const,
  protocol: 3,
  server: { version: "test" },
  features: { methods: METHODS, events: [] },
};

/** What attention.list answers from now on, and how many times it was asked. */
let listPayload: unknown = { items: [] };
let listCalls = 0;
/** When set, exec.approval.resolve is refused with this error (N4: a failure said in words). */
let resolveRefusal: { code: string; message: string } | null = null;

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
  listPayload = { items: [] };
  listCalls = 0;
  resolveRefusal = null;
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
          features: { methods: METHODS, events: [] },
        },
      });
    }
    if (frame.type === "req" && frame.method === "attention.ack") {
      ackCalls.push({ id: (frame as { params?: { id?: string } }).params?.id ?? "" });
      socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: { ok: true } });
    }
    if (frame.type === "req" && frame.method === "attention.list") {
      listCalls += 1;
      socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: listPayload });
    }
    if (frame.type === "req" && frame.method === "exec.approval.resolve") {
      if (resolveRefusal) {
        socket.receive({ type: "res", id: frame.id ?? "", ok: false, error: resolveRefusal });
      } else {
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: { ok: true } });
      }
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
async function boot(ui: ReactNode = <InboxFixture />) {
  const view = render(<StoresProvider value={stores}>{ui}</StoresProvider>);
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

// N3 (.goal/SPEC-needs-you-activity.md §3): a decision is made where it is opened. On the phone
// a tap on a decision card asks the shell for the drawer; a tap on a notice confirms it —
// nothing is left open over a card that is gone; a deep link asks for the drawer once. The
// 「出错了」 group confirms its own with 「都算了」, one by one, and touches nothing else.
describe("InboxPage decides in the drawer (N3)", () => {
  let media: ReturnType<typeof installFakeLayoutMedia> | null = null;
  const address = () => decodeURIComponent(window.location.pathname + window.location.search);

  afterEach(() => {
    media?.restore();
    media = null;
    window.history.replaceState(null, "", "/");
  });

  /** The page on the phone, inside a shell that only records what it is asked to open. */
  async function bootPhone(url = "/inbox") {
    media = installFakeLayoutMedia("phone");
    const openInspector = vi.fn();
    window.history.replaceState(null, "", url);
    await boot(
      <ShellContext.Provider value={{ railManaged: true, openInspector }}>
        <InboxFixture />
      </ShellContext.Provider>,
    );
    return { openInspector };
  }

  it("「都算了」 confirms the failed runs only, one by one", async () => {
    seed([
      item("run.error:r1", "run.error"),
      item("run.error:r2", "run.error"),
      item("run.done:d1", "run.done"),
      item("approval.exec:ap1", "approval.exec"),
    ]);
    await boot();
    fireEvent.click(screen.getByTestId("inbox-errors-dismiss"));
    await waitFor(() => {
      expect(ackCalls.map((call) => call.id).toSorted()).toEqual(["run.error:r1", "run.error:r2"]);
    });
    // The completion and the command are still waiting (the fold is on the page and in the column).
    expect(screen.getByTestId("inbox-open")).toBeTruthy();
    expect(screen.getAllByTestId("inbox-completed").length).toBeGreaterThan(0);
  });

  it("no failed runs, no 「都算了」", async () => {
    seed([item("approval.exec:ap1", "approval.exec")]);
    await boot();
    expect(screen.queryByTestId("inbox-errors-dismiss")).toBeNull();
  });

  it("on the phone a tap on a decision card asks for the drawer and names the item", async () => {
    seed([item("approval.exec:ap1", "approval.exec")]);
    const { openInspector } = await bootPhone();
    const card = screen.getByTestId("attention-card");
    fireEvent.click(within(card).getByTestId("attention-open"));
    expect(openInspector).toHaveBeenCalledTimes(1);
    expect(address()).toBe("/inbox?item=approval.exec:ap1");
    // Opening is not deciding.
    expect(ackCalls).toEqual([]);
  });

  it("on the phone a tap on a notice confirms it and asks for no drawer", async () => {
    seed([item("run.error:r1", "run.error")]);
    const { openInspector } = await bootPhone();
    fireEvent.click(screen.getByTestId("attention-open"));
    await waitFor(() => {
      expect(ackCalls).toContainEqual({ id: "run.error:r1" });
    });
    expect(openInspector).not.toHaveBeenCalled();
  });

  it("a deep link to an open decision asks for the drawer once", async () => {
    seed([item("approval.exec:ap1", "approval.exec")]);
    const { openInspector } = await bootPhone("/inbox?item=approval.exec:ap1");
    await waitFor(() => {
      expect(openInspector).toHaveBeenCalledTimes(1);
    });
    // A later attention change must not ask again — the drawer is the user's to close.
    act(() => {
      stores.attention.setState((state) => ({
        items: [...state.items, item("question:q1", "question")],
      }));
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(openInspector).toHaveBeenCalledTimes(1);
  });

  it("a deep link to a notice confirms it and asks for no drawer", async () => {
    seed([item("run.error:r1", "run.error")]);
    const { openInspector } = await bootPhone("/inbox?item=run.error:r1");
    await waitFor(() => {
      expect(ackCalls).toContainEqual({ id: "run.error:r1" });
    });
    expect(openInspector).not.toHaveBeenCalled();
  });
});

// N4 (.goal/SPEC-needs-you-activity.md §3): the page tells the truth about its own state. A
// refused pull is 「没拿到清单 · 重试」 — not an eternal loading; a gateway without the list is
// 「不支持」 — not 「现在没有需要你的事」; lost to the gateway is a bar and gray buttons; an
// action that fails is said in the reader's words first; a restart that took decisions away is
// named; coming back to the page pulls the list again.
describe("InboxPage tells the truth (N4)", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("a refused pull shows 没拿到清单 · 重试, and the retry pulls the list again", async () => {
    stores.attention.setState(() => ({ items: [], loaded: false, error: "boom" }));
    await boot();
    act(() => {
      useConnectionStore.getState().connected(HELLO);
    });
    const retry = screen.getByTestId("inbox-retry");
    expect(retry.textContent).toContain(i18n.t("inbox.fetchFailed", { reason: "boom" }));
    expect(screen.queryByTestId("inbox-empty")).toBeNull();
    expect(screen.queryByTestId("inbox-loading")).toBeNull();
    listPayload = {
      items: [
        {
          id: "approval.exec:ap9",
          kind: "approval.exec",
          status: "open",
          createdAtMs: Date.now() - 1000,
          updatedAtMs: Date.now() - 1000,
          detail: { command: "ls" },
        },
      ],
    };
    const before = listCalls;
    fireEvent.click(screen.getByTestId("inbox-retry-button"));
    await waitFor(() => {
      expect(listCalls).toBe(before + 1);
    });
    await waitFor(() => {
      expect(document.getElementById("attention-approval.exec:ap9")).not.toBeNull();
    });
    expect(screen.queryByTestId("inbox-retry")).toBeNull();
  });

  it("an old gateway without the list is 不支持, not 「nothing needs you」", async () => {
    stores.attention.setState(() => ({ items: [], loaded: true }));
    await boot();
    act(() => {
      useConnectionStore.getState().connected({ ...HELLO, features: { methods: [], events: [] } });
    });
    expect(screen.getByTestId("inbox-unsupported").textContent).toContain(
      i18n.t("inbox.unsupported"),
    );
    expect(screen.queryByTestId("inbox-empty")).toBeNull();
    expect(screen.queryByTestId("inbox-loading")).toBeNull();
  });

  it("lost to the gateway: a bar over the page, the buttons gray until it is back", async () => {
    seed([item("approval.exec:ap1", "approval.exec")]);
    await boot();
    expect(screen.queryByTestId("inbox-offline")).toBeNull();
    act(() => {
      useConnectionStore
        .getState()
        .reconnecting({ attempt: 1, delayMs: 1000, error: "socket closed", errorCode: null });
    });
    expect(screen.getByTestId("inbox-offline").textContent).toContain(i18n.t("inbox.offline"));
    expect((screen.getByTestId("attention-allow-once") as HTMLButtonElement).disabled).toBe(true);
    act(() => {
      useConnectionStore.getState().connected(HELLO);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("inbox-offline")).toBeNull();
    });
    await waitFor(() => {
      expect((screen.getByTestId("attention-allow-once") as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
  });

  it("an action that fails is said in the reader's words first, the reason after", async () => {
    seed([item("approval.exec:ap1", "approval.exec")]);
    await boot();
    resolveRefusal = { code: "INVALID_REQUEST", message: "approval not found: expired" };
    fireEvent.click(screen.getByTestId("attention-deny"));
    await waitFor(() => {
      expect(screen.getByTestId("attention-error").textContent).toContain("approval not found");
    });
    expect(screen.getByTestId("attention-error").textContent).toBe(
      i18n.t("error.actionFailed", {
        reason: i18n.t("error.gatewayRefused", { reason: "approval not found: expired" }),
      }),
    );
  });

  it("a restart that took open decisions away is named, and can be let go of", async () => {
    stores.attention.setState(() => ({
      items: [],
      loaded: true,
      stale: { count: 2, at: Date.now() },
    }));
    await boot();
    act(() => {
      useConnectionStore.getState().connected(HELLO);
    });
    expect(screen.getByTestId("inbox-stale").textContent).toContain(
      i18n.t("inbox.stale", { count: "2" }),
    );
    fireEvent.click(screen.getByTestId("inbox-stale-dismiss"));
    await waitFor(() => {
      expect(screen.queryByTestId("inbox-stale")).toBeNull();
    });
  });

  it("coming back to the page pulls the list again; going away does not", async () => {
    seed([item("approval.exec:ap1", "approval.exec")]);
    await boot();
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(listCalls).toBe(0);
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => {
      expect(listCalls).toBe(1);
    });
    visibility.mockRestore();
  });
});

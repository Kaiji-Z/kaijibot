// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "../domain/types.ts";
import { i18n } from "../i18n/index.ts";
import { useConnectionStore } from "../state/connectionStore.ts";
import { StoresProvider } from "../state/stores-context.tsx";
import { createAppStores } from "../state/stores.ts";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import { installFakeStorage, type InstalledStorage } from "../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../test-fixtures/fake-websocket.ts";
import { AppPages } from "./AppPages.tsx";
import { AppShell } from "./AppShell.tsx";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";

// N3 (.goal/SPEC-needs-you-activity.md §3): on the phone a decision is made where it is opened.
// A deep link to an open command opens the drawer by itself, the drawer's footer carries the
// decision buttons, and a decision closes it. A deep link to a notice confirms the notice and
// opens nothing — nothing is left open over a card that is gone.

const HELLO = {
  type: "hello-ok" as const,
  protocol: 3,
  server: { version: "test" },
  features: { methods: [], events: [] },
};

const COMMAND: AttentionItem = {
  id: "approval.exec:ap1",
  kind: "approval.exec",
  status: "open",
  agentId: "main",
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  detail: { kind: "approval.exec", approvalId: "ap1", command: "rm -rf dist", cwd: "/w" },
};

const NOTICE: AttentionItem = {
  id: "run.done:d1",
  kind: "run.done",
  status: "open",
  agentId: "main",
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  detail: { kind: "run.done", preview: "done" },
};

let media: ReturnType<typeof installFakeLayoutMedia>;
let local: InstalledStorage;
let sockets: InstalledFakeWebSocket;
/** jsdom has no scrolling; the page scrolls a deep-linked card into view. */
const scrollIntoView = vi.fn();

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  Element.prototype.scrollIntoView = scrollIntoView;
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

type Sent = { method: string; params: unknown };

/** Boots the phone shell on `url` with `items` in the attention store; answers the connect,
 *  the lookups and the actions, and returns what the shell sent. */
async function bootPhone(url: string, items: AttentionItem[]) {
  media = installFakeLayoutMedia("phone");
  const stores = createAppStores();
  stores.attention.setState(() => ({ items, loaded: true }));
  window.history.replaceState(null, "", url);
  // The shell draws the chrome; the page for the address is its child, as bootstrap mounts it.
  render(
    <StoresProvider value={stores}>
      <AppShell>
        <AppPages />
      </AppShell>
    </StoresProvider>,
  );
  const sent: Sent[] = [];
  const socket = sockets.last();
  socket.onSend = (raw: string) => {
    const frame = JSON.parse(raw) as {
      type?: string;
      id?: string;
      method?: string;
      params?: unknown;
    };
    if (frame.type !== "req") {
      return;
    }
    const answer = (payload: unknown) =>
      socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload });
    switch (frame.method) {
      case "connect":
        answer({
          type: "hello-ok",
          protocol: 3,
          server: { version: "test" },
          features: { methods: [], events: [] },
        });
        return;
      case "exec.approval.get":
        answer({
          id: "ap1",
          allowedDecisions: ["allow-once", "deny"],
          expiresAtMs: Date.now() + 1_000_000,
        });
        return;
      case "exec.approvals.get":
        answer({
          path: "/approvals.json",
          exists: true,
          file: { version: 1, defaults: { ask: "always", askFallback: "deny" } },
        });
        return;
      case "config.get":
        answer({ exists: true, valid: true, resolved: {} });
        return;
      case "exec.approval.resolve":
      case "attention.ack":
        sent.push({ method: frame.method ?? "", params: frame.params });
        answer({ ok: true });
        return;
      default:
        answer({ ok: true });
    }
  };
  socket.open();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
  await waitFor(() => {
    expect(socket.sentFrames().some((entry) => entry.method === "connect")).toBe(true);
  });
  await act(async () => {
    useConnectionStore.getState().connected(HELLO);
  });
  return { sent, stores };
}

describe("AppShell phone drawer decides (N3)", () => {
  it("a deep link to an open command opens the drawer with its buttons in the footer; a decision closes it", async () => {
    const { sent } = await bootPhone("/inbox?item=approval.exec:ap1", [COMMAND]);
    // Opened by the link — nobody pressed anything.
    const drawer = await screen.findByTestId("sheet");
    expect(drawer.getAttribute("data-side")).toBe("bottom");
    const footer = screen.getByTestId("sheet-footer");
    const deny = footer.querySelector("[data-testid='drawer-deny']") as HTMLButtonElement | null;
    const allowOnce = footer.querySelector(
      "[data-testid='drawer-allow-once']",
    ) as HTMLButtonElement | null;
    expect(deny).not.toBeNull();
    expect(allowOnce).not.toBeNull();
    // The footer carries the decision: nothing in the drawer's body asks for it.
    expect(drawer.querySelector("[data-testid='inspector-inbox']")?.textContent).toContain(
      "rm -rf dist",
    );
    await waitFor(() => {
      expect(deny?.disabled).toBe(false);
    });
    fireEvent.click(deny as HTMLButtonElement);
    await waitFor(() => {
      expect(sent).toContainEqual({
        method: "exec.approval.resolve",
        params: { id: "ap1", decision: "deny" },
      });
    });
    // The drawer goes with the decision.
    await waitFor(() => {
      expect(screen.queryByTestId("sheet")).toBeNull();
    });
  });

  it("a deep link to a notice confirms it and opens no drawer", async () => {
    const { sent } = await bootPhone("/inbox?item=run.done:d1", [NOTICE]);
    await waitFor(() => {
      expect(sent).toContainEqual({ method: "attention.ack", params: { id: "run.done:d1" } });
    });
    // Give a drawer every chance to show before judging.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("sheet")).toBeNull();
  });

  it("the drawer is asked for once per link: closing it does not bring it back", async () => {
    await bootPhone("/inbox?item=approval.exec:ap1", [COMMAND]);
    await screen.findByTestId("sheet");
    fireEvent.click(
      screen.getByTestId("sheet").querySelector("[aria-label='Close']") as HTMLElement,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("sheet")).toBeNull();
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("sheet")).toBeNull();
  });
});

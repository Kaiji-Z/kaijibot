// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AttentionItem } from "../domain/types.ts";
import { i18n } from "../i18n/index.ts";
import { useConnectionStore } from "../state/connectionStore.ts";
import { StoresProvider } from "../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../state/stores.ts";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import { installFakeStorage } from "../test-fixtures/fake-storage.ts";
import { installFakeWebSocket } from "../test-fixtures/fake-websocket.ts";
import { AppShell } from "./AppShell.tsx";
import { configureGatewayConnection, getGatewayConnection } from "./gateway-connection.ts";

// Spec 5.4's badge expectation: the tab shows the number of open items and it disappears
// when the last one is handled. N1 (.goal/SPEC-needs-you-activity.md §3, operator decision 7)
// narrows what counts: the number is the decisions waiting (approvals, questions, pairings);
// failed runs are only pointed at with a dot and completion notices are not counted at all.

function badgeItem(id: string, kind: AttentionItem["kind"] = "approval.exec"): AttentionItem {
  return {
    id,
    kind,
    status: "open",
    createdAt: Date.now() - 1000,
    updatedAt: Date.now() - 1000,
    detail: {},
  };
}

let stores: AppStores;

beforeEach(async () => {
  installFakeStorage("localStorage");
  installFakeWebSocket();
  installFakeLayoutMedia("wide");
  useConnectionStore.getState().reset();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
});

describe("AppShell inbox badge", () => {
  it("hidden while there are no open items", () => {
    render(
      <StoresProvider value={stores}>
        <AppShell />
      </StoresProvider>,
    );
    const badge = screen.getByTestId("nav-inbox-badge");
    expect(badge.hidden).toBe(true);
  });

  it("shows the open count and clears it when the last item is handled", () => {
    render(
      <StoresProvider value={stores}>
        <AppShell />
      </StoresProvider>,
    );
    act(() => {
      stores.attention.setState(() => ({ items: [badgeItem("a"), badgeItem("b")], loaded: true }));
    });
    const badge = screen.getByTestId("nav-inbox-badge");
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("2");
    act(() => {
      stores.attention.setState((state) => ({
        items: state.items.map((entry) => ({ ...entry, status: "acknowledged" as const })),
      }));
    });
    expect(badge.hidden).toBe(true);
    expect(badge.textContent).toBe("");
  });
});

describe("AppShell inbox badge counts decisions only (N1)", () => {
  function mount(items: AttentionItem[]) {
    render(
      <StoresProvider value={stores}>
        <AppShell />
      </StoresProvider>,
    );
    act(() => {
      stores.attention.setState(() => ({ items, loaded: true }));
    });
    return {
      badge: screen.getByTestId("nav-inbox-badge"),
      dot: screen.queryByTestId("nav-inbox-dot"),
    };
  }

  it("one approval and one error: the badge says 1 and the error dot is on", () => {
    const { badge, dot } = mount([badgeItem("a"), badgeItem("r", "run.error")]);
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("1");
    expect(dot).not.toBeNull();
    expect((dot as HTMLElement).hidden).toBe(false);
  });

  it("only an error: no badge, the dot is on", () => {
    const { badge, dot } = mount([badgeItem("r", "run.error")]);
    expect(badge.hidden).toBe(true);
    expect(badge.textContent).toBe("");
    expect(dot).not.toBeNull();
    expect((dot as HTMLElement).hidden).toBe(false);
  });

  it("a completion notice alone: no badge and no dot", () => {
    const { badge, dot } = mount([badgeItem("d", "run.done")]);
    expect(badge.hidden).toBe(true);
    // The dot is kept in the tree and hidden — the same way the number is.
    expect(dot).not.toBeNull();
    expect((dot as HTMLElement).hidden).toBe(true);
  });

  it("the dot goes out with the last open error and says how many there are", () => {
    const { dot } = mount([badgeItem("r1", "run.error"), badgeItem("r2", "run.error")]);
    expect(dot).not.toBeNull();
    expect((dot as HTMLElement).getAttribute("aria-label")).toBe(
      i18n.t("inbox.dotAria", { count: "2" }),
    );
    act(() => {
      stores.attention.setState((state) => ({
        items: state.items.map((entry) => ({ ...entry, status: "acknowledged" as const })),
      }));
    });
    expect(screen.getByTestId("nav-inbox-dot").hidden).toBe(true);
  });
});

// D3 (.goal/SPEC-needs-you-activity.md §3): the 动态 tab carries no number and no dot — a run
// that failed is pointed at in 需要你, not here. It never had one; this pins it.
describe("AppShell activity tab (D3)", () => {
  it("carries no number and no dot, whatever is waiting or has failed", () => {
    render(
      <StoresProvider value={stores}>
        <AppShell />
      </StoresProvider>,
    );
    act(() => {
      stores.attention.setState(() => ({
        items: [badgeItem("a"), badgeItem("r", "run.error")],
        loaded: true,
      }));
    });
    const link = screen.getByRole("link", { name: "Activity" });
    expect(link.querySelector("[data-testid$='-badge'], [data-testid$='-dot']")).toBeNull();
    expect(screen.getByTestId("nav-inbox-badge").hidden).toBe(false);
  });
});

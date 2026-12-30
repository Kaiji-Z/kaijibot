// @vitest-environment-options {"url": "http://127.0.0.1:5174/inbox"}
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import { installFakeLayoutMedia } from "../../test-fixtures/fake-match-media.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { InboxInspector } from "./InboxInspector.tsx";
import { InboxNav } from "./InboxNav.tsx";

// R38 (spec §14.3): the 需要你 tab's selector column and details column. Which item is selected
// is the address's (`?item=`); the fold of “已处理” is the one store the page shares.

let stores: AppStores;
let sockets: InstalledFakeWebSocket;
const NOW = Date.now();

function item(
  id: string,
  kind: AttentionItem["kind"],
  extra: Partial<AttentionItem> = {},
): AttentionItem {
  return {
    id,
    kind,
    status: "open",
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    detail: {},
    ...extra,
  };
}

function seed(items: AttentionItem[], loaded = true) {
  act(() => {
    stores.attention.setState(() => ({ items, loaded }));
  });
}

const address = () => decodeURIComponent(window.location.pathname + window.location.search);

function renderColumns(url = "/inbox") {
  window.history.replaceState(null, "", url);
  return render(
    <StoresProvider value={stores}>
      <InboxNav />
      <InboxInspector />
    </StoresProvider>,
  );
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  stores = createAppStores();
  stores.bots.getState().agentList({
    bots: [
      { id: "main", name: "总管" },
      { id: "writer", name: "writer" },
    ],
    defaultId: "main",
  });
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/inbox");
});

const EXEC = item("approval.exec:ap1", "approval.exec", {
  agentId: "main",
  detail: { command: "rm -rf /tmp/x\n--force", cwd: "/home/kaiji" },
});

describe("InboxNav", () => {
  it("lists what is open by kind — what needs a decision first — with how long it has waited", () => {
    seed([
      item("run.error:r1", "run.error", { agentId: "main", detail: { errorMessage: "boom" } }),
      EXEC,
      item("question:q1", "question", { agentId: "writer", detail: { question: "Which branch?" } }),
    ]);
    renderColumns();
    const titles = screen
      .getAllByTestId("inbox-group")
      .map((group) => group.querySelector(".pane-nav__section-title")?.textContent);
    // The failed run has a group of its own since N1 — it is not a kind among the decisions.
    expect(titles).toEqual(["Commands to approve1", "Questions1"]);
    expect(screen.getByTestId("inbox-nav-errors").textContent).toContain("Failed (1)");
    const row = screen.getByTestId("inbox-row-approval.exec:ap1");
    expect(row.textContent).toContain("总管");
    expect(row.textContent).toContain("rm -rf /tmp/x");
    // The long command is one line here; the details column has it whole.
    expect(row.textContent).not.toContain("--force");
    expect(row.textContent).toContain("Waiting 1m");
    expect(screen.queryByTestId("inbox-done-toggle")).toBeNull();
  });

  it("a row's pick is the address's, and the details column follows it", () => {
    seed([EXEC]);
    renderColumns();
    expect(screen.getByTestId("inspector-inbox-count-approval.exec").textContent).toBe("1");
    expect(screen.getByTestId("inspector-inbox-count-pairing").textContent).toBe("0");
    const row = screen.getByTestId("inbox-row-approval.exec:ap1");
    fireEvent.click(row);
    expect(address()).toBe("/inbox?item=approval.exec:ap1");
    expect(row.getAttribute("aria-pressed")).toBe("true");
    // The card shortens the command; the details column shows it whole, and where it runs.
    expect(screen.getByTestId("inspector-inbox-text").textContent).toBe("rm -rf /tmp/x\n--force");
    const inspector = screen.getByTestId("inspector-inbox");
    expect(inspector.textContent).toContain("总管");
    expect(inspector.textContent).toContain("/home/kaiji");
    expect(inspector.textContent).toContain("Open");
    // A second click on the picked row puts it back.
    fireEvent.click(row);
    expect(address()).toBe("/inbox");
    expect(screen.getByTestId("inspector-inbox-count-approval.exec")).toBeTruthy();
  });

  it("the way into the conversation lands in the item's own session when it names one", () => {
    seed([{ ...EXEC, sessionKey: "agent:main:main" }]);
    renderColumns("/inbox?item=approval.exec:ap1");
    fireEvent.click(screen.getByTestId("inspector-inbox-open"));
    expect(address()).toBe("/bot?id=main&session=agent:main:main");
  });

  it("a handoff opens the receiving bot's conversation", () => {
    seed([
      item("handoff.done:h1", "handoff.done", {
        agentId: "main",
        sessionKey: "agent:main:main",
        detail: { toAgentId: "writer", fromAgentId: "main" },
      }),
    ]);
    renderColumns("/inbox?item=handoff.done:h1");
    expect(screen.getByTestId("inspector-inbox").textContent).toContain("总管 → writer");
    fireEvent.click(screen.getByTestId("inspector-inbox-open"));
    // The item's session is the sender's; the result lives with the receiver, so only the bot.
    expect(address()).toBe("/bot?id=writer");
  });

  it("the fold of “已处理” moves the store the page reads", () => {
    seed([EXEC, item("run.done:d1", "run.done", { status: "acknowledged" })]);
    renderColumns();
    expect(screen.queryByTestId("inbox-row-run.done:d1")).toBeNull();
    expect(screen.getByTestId("inbox-done-toggle").textContent).toBe("Handled (1)");
    fireEvent.click(screen.getByTestId("inbox-done-toggle"));
    expect(screen.getByTestId("inbox-row-run.done:d1")).toBeTruthy();
    expect(stores.inbox.getState().doneOpen).toBe(true);
    fireEvent.click(screen.getByTestId("inbox-done-toggle"));
    expect(screen.queryByTestId("inbox-row-run.done:d1")).toBeNull();
    expect(stores.inbox.getState().doneOpen).toBe(false);
  });

  it("before the first pull the column holds its place; with nothing open it says so", () => {
    seed([], false);
    const view = renderColumns();
    expect(screen.queryByTestId("inbox-done-toggle")).toBeNull();
    expect(screen.getByTestId("inbox-nav").querySelector(".conv-nav__skeleton")).toBeTruthy();
    seed([]);
    expect(screen.getByTestId("inbox-nav").textContent).toContain("Nothing waiting");
    view.unmount();
  });

  it("an address naming an item that is gone says so instead of drawing an empty column", () => {
    seed([EXEC]);
    renderColumns("/inbox?item=ghost");
    expect(screen.getByTestId("inspector-inbox").textContent).toBe("This entry is gone.");
  });
});

// N1 (.goal/SPEC-needs-you-activity.md §3): the selector column keeps the same three parts as
// the page — the decisions, the failed runs in a group of their own, the completion notices
// under a fold that is closed until opened.
describe("InboxNav keeps errors and completions apart (N1)", () => {
  it("a failed run stands in 「出错了」, apart from the decisions", () => {
    seed([
      item("run.error:r1", "run.error", { agentId: "main", detail: { errorMessage: "boom" } }),
      EXEC,
    ]);
    renderColumns();
    const titles = screen
      .getAllByTestId("inbox-group")
      .map((group) => group.querySelector(".pane-nav__section-title")?.textContent);
    expect(titles).toEqual(["Commands to approve1"]);
    const errors = screen.getByTestId("inbox-nav-errors");
    expect(errors.querySelector(".pane-nav__section-title")?.textContent).toBe("Failed (1)");
    expect(screen.getByTestId("inbox-row-run.error:r1").textContent).toContain("boom");
  });

  it("a completion notice waits under the 今天完成 fold, closed until opened", () => {
    seed([EXEC, item("run.done:d1", "run.done", { agentId: "main", detail: { preview: "ok" } })]);
    renderColumns();
    expect(screen.queryByTestId("inbox-row-run.done:d1")).toBeNull();
    const toggle = screen.getByTestId("inbox-completed-toggle");
    expect(toggle.textContent).toBe("Completed today (1)");
    fireEvent.click(toggle);
    expect(screen.getByTestId("inbox-row-run.done:d1").textContent).toContain("ok");
    // The page's toggle and this one move the same fold.
    expect(stores.inbox.getState().completedOpen).toBe(true);
  });

  it("nothing open but a completion: no kind group, the fold alone", () => {
    seed([item("run.done:d1", "run.done", { agentId: "main" })]);
    renderColumns();
    expect(screen.queryByTestId("inbox-group")).toBeNull();
    expect(screen.getByTestId("inbox-completed-toggle").textContent).toBe("Completed today (1)");
  });
});

// N3: on the phone the details are the bottom drawer and its footer carries the decision, so
// the details must not send the reader back to the card — that note is for the layouts where
// the card stands beside.
describe("InboxInspector in the drawer (N3)", () => {
  it("on the phone the details do not point back at the card; beside the list they do", () => {
    seed([EXEC]);
    const media = installFakeLayoutMedia("phone");
    window.history.replaceState(null, "", "/inbox?item=approval.exec:ap1");
    const view = render(
      <StoresProvider value={stores}>
        <InboxInspector />
      </StoresProvider>,
    );
    expect(screen.getByTestId("inspector-inbox").textContent).not.toContain("Decide on its card");
    view.unmount();
    media.set("wide");
    renderColumns("/inbox?item=approval.exec:ap1");
    expect(screen.getByTestId("inspector-inbox").textContent).toContain("Decide on its card");
    media.restore();
  });

  it("on the phone an open question is not repeated in the details — the footer asks it", () => {
    seed([item("question:q1", "question", { detail: { question: "Which way?", options: ["a"] } })]);
    const media = installFakeLayoutMedia("phone");
    window.history.replaceState(null, "", "/inbox?item=question:q1");
    const view = render(
      <StoresProvider value={stores}>
        <InboxInspector />
      </StoresProvider>,
    );
    expect(screen.queryByTestId("inspector-inbox-text")).toBeNull();
    view.unmount();
    // Beside the list the question stands in the details, whole.
    media.set("wide");
    renderColumns("/inbox?item=question:q1");
    expect(screen.getByTestId("inspector-inbox-text").textContent).toBe("Which way?");
    media.restore();
  });
});

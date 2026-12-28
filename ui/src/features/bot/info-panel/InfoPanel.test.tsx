// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { displayPrefsStore } from "../../../app/display-prefs.ts";
import {
  configureGatewayConnection,
  getGatewayConnection,
} from "../../../app/gateway-connection.ts";
import { appRouter } from "../../../app/router.ts";
import type { RunView } from "../../../domain/types.ts";
import { i18n } from "../../../i18n/index.ts";
import { EMPTY_COORDINATION_STATE } from "../../../state/coordinationStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import { installFakeStorage } from "../../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../../test-fixtures/fake-websocket.ts";
import { InfoPanel } from "./InfoPanel.tsx";

// T2.7 acceptance: four tabs; 概况 shows the model, the config-read channel binding and the
// last runs; 协调 lists the bot's rooms and subtask lanes (T4.5); 会话 lists the sessions under
// the bot, opens, creates, renames and deletes them, and runs the common commands (operator
// 2026-12-22); 用量 renders the live sessions.usage shape. The requests go through the
// fake-socket handshake, like the page itself does (R10b: no requests before hello).

let sockets: InstalledFakeWebSocket;

const run = (over: Partial<RunView> = {}): RunView => ({
  runId: "r1",
  sessionKey: "agent:main:main",
  startedAt: Date.now() - 60_000,
  endedAt: Date.now() - 30_000,
  state: "done",
  steps: [],
  children: [],
  ...over,
});

const RESPONSES: Record<string, unknown> = {
  // sessions.list {agentId} is server-scoped to that bot: only its own sessions come back.
  "sessions.list": {
    sessions: [
      { key: "agent:main:main" },
      { key: "agent:main:subagent:abc", displayName: "research" },
    ],
  },
  // The sessions tab's calls (shapes recorded live 2026-12-22).
  "sessions.create": { ok: true, key: "agent:main:dashboard:new" },
  "sessions.patch": { ok: true },
  "sessions.delete": { ok: true, deleted: true },
  "sessions.reset": { ok: true },
  "sessions.compact": { ok: true, compacted: false, reason: "no real conversation messages" },
  "sessions.usage": {
    sessions: [
      {
        key: "agent:main:main",
        usage: {
          totalTokens: 43_208,
          totalCost: 0.0014,
          dailyBreakdown: [
            { date: "2026-12-19", tokens: 100, cost: 0.0001 },
            { date: "2026-12-20", tokens: 43_208, cost: 0.0014 },
          ],
        },
      },
    ],
  },
  // The real `agents.list` is an ARRAY of {id, …} entries (session-utils.ts) — the fixture
  // used to model an object keyed by bot id, a shape the gateway never sends.
  "config.get": { agents: { list: [{ id: "main", bindings: { feishu: { appId: "x" } } }] } },
};

async function handshakeAndAnswer() {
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
  await answerPending();
}

/** Answers every still-unanswered request frame with the canned payload. */
const answeredIds = new Set<string>();

async function answerPending() {
  const socket = sockets.last();
  for (const frame of socket.sentFrames() as Array<{ id: string; method?: string }>) {
    if (frame.method && RESPONSES[frame.method] && !answeredIds.has(frame.id)) {
      answeredIds.add(frame.id);
      socket.receive({
        type: "res",
        id: frame.id,
        ok: true,
        payload: RESPONSES[frame.method]!,
      });
    }
  }
  await act(async () => {});
}

const sentMethods = () =>
  sockets
    .last()
    .sentFrames()
    .map((frame) => (frame as { method?: string }).method ?? frame.event);

/** The request frames of `method` the socket sent, oldest first. */
const framesOf = (method: string) =>
  sockets
    .last()
    .sentFrames()
    .filter((frame) => (frame as { method?: string }).method === method) as Array<{
    id: string;
    params?: Record<string, unknown>;
  }>;

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  answeredIds.clear();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  getGatewayConnection().start(); // the page owns the connection; the panel only uses it
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
});

describe("InfoPanel", () => {
  it("概况 shows the model, the config-read channel binding, and the recent runs", async () => {
    render(
      <InfoPanel
        botId="main"
        sessionKey="agent:main:main"
        bot={{ id: "main", name: "main", model: "zai/glm-5.3-flash" }}
        runs={[run()]}
      />,
    );
    await handshakeAndAnswer();
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("info-overview").textContent).toContain("zai/glm-5.3-flash");
    await waitFor(() => {
      expect(screen.getByTestId("info-overview").textContent).toContain("bound");
    });
    expect(screen.getAllByTestId("info-run")).toHaveLength(1);
    expect(screen.getByTestId("info-run").textContent).toContain("Done");
    expect(sentMethods()).toContain("config.get");
  });

  // The reply-metadata ⓘ line's switch (operator 2026-12-25): on by default, off on a click,
  // remembered by the display-prefs store. It is the app's switch, as the settings page's are.
  it("概况's reply-info switch is the app's switch, on by default and off on a click", async () => {
    displayPrefsStore.reload();
    render(<InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />);
    await handshakeAndAnswer();
    const toggle = screen.getByTestId("info-reply-meta-toggle");
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.className).toContain("switch--on");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.className).not.toContain("switch--on");
    expect(displayPrefsStore.get()).toEqual({ replyMeta: false });
  });

  it("协调 lists this bot's rooms and subtask lanes (T4.5)", () => {
    const stores = createAppStores();
    stores.coordination.setState(() => ({
      ...EMPTY_COORDINATION_STATE,
      loaded: true,
      rooms: [
        {
          id: "r1",
          name: "发布小组",
          memberAgentIds: ["main", "writer"],
          defaultAgentId: "main",
          sessionKeys: { main: "agent:main:room-r1", writer: "agent:writer:room-r1" },
          createdAtMs: 1,
          updatedAtMs: 1,
        },
      ],
    }));
    stores.bots.getState().agentList({
      bots: [
        { id: "main", name: "main" },
        { id: "writer", name: "writer" },
      ],
      defaultId: "main",
    });
    stores.bots.setState((state) => ({
      ...state,
      runs: {
        r9: run({
          runId: "r9",
          botId: "main",
          sessionKey: "agent:main:subagent:abc",
          state: "running",
          endedAt: undefined,
        }),
      },
    }));
    render(
      <StoresProvider value={stores}>
        <InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />
      </StoresProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Coordination" }));
    // The room and the spawned-subtask lane; handoffs have no rows any more.
    expect(screen.getByTestId("info-coord-room").textContent).toContain("发布小组");
    expect(screen.getByTestId("info-coord-lane")).toBeDefined();
    expect(screen.queryByTestId("info-coord-sent")).toBeNull();
    expect(screen.queryByTestId("info-coord-received")).toBeNull();
  });

  it("会话 lists the bot's own conversation and its sessions, and opens them (operator 2026-12-22)", async () => {
    const navigate = vi.spyOn(appRouter, "navigate").mockImplementation(() => {});
    const stores = createAppStores();
    // The rows the store holds after `sessions.list` and the flat `sessions.changed` frames.
    stores.bots.getState().sessionSnapshot([
      { key: "agent:main:main", kind: "direct", updatedAt: 5 },
      { key: "agent:main:dashboard:older", kind: "direct", updatedAt: 10 },
      {
        key: "agent:main:dashboard:newer",
        kind: "direct",
        updatedAt: 20,
        lastMessagePreview: "帮我看一下 /reset 的行为\n后面一行",
      },
      // A room member's session has the same key shape as one the user opened.
      { key: "agent:main:dashboard:room", kind: "direct", updatedAt: 90 },
      { key: "agent:main:subagent:abc", kind: "direct", updatedAt: 95, displayName: "research" },
      { key: "agent:main:main:heartbeat", kind: "direct", updatedAt: 99 },
    ]);
    stores.coordination.setState(() => ({
      ...EMPTY_COORDINATION_STATE,
      loaded: true,
      rooms: [
        {
          id: "r1",
          name: "发布小组",
          memberAgentIds: ["main", "writer"],
          defaultAgentId: "main",
          sessionKeys: { main: "agent:main:dashboard:room" },
          createdAtMs: 1,
          updatedAtMs: 1,
        },
      ],
    }));
    render(
      <StoresProvider value={stores}>
        <InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />
      </StoresProvider>,
    );
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    // Own conversation first, then the sessions freshest first; the room member, the spawned
    // child and the heartbeat row are not the user's to pick. No request: the rows are here.
    const rows = screen.getAllByTestId("info-session");
    expect(rows.map((row) => row.getAttribute("data-current"))).toEqual(["true", "false", "false"]);
    expect(rows[0]?.textContent).toContain("Main conversation");
    // An untitled session is called after the first line of its last message.
    expect(rows[1]?.textContent).toContain("帮我看一下 /reset 的行为");
    expect(screen.queryByText("research")).toBeNull();
    expect(sentMethods()).not.toContain("sessions.list");

    fireEvent.click(screen.getAllByTestId("session-open")[2]!);
    expect(navigate).toHaveBeenLastCalledWith("bot", {
      id: "main",
      session: "agent:main:dashboard:older",
    });
    fireEvent.click(screen.getAllByTestId("session-open")[0]!);
    expect(navigate).toHaveBeenLastCalledWith("bot", { id: "main" });

    // The own conversation has no rename or delete; a session has both.
    expect(within(rows[0]!).queryByTestId("session-rename")).toBeNull();
    expect(within(rows[1]!).getByTestId("session-rename")).toBeDefined();
    expect(within(rows[1]!).getByTestId("session-delete")).toBeDefined();
    navigate.mockRestore();
  });

  // 搜索、置顶与按天分组 (chat-parity C4, 2026-12-28): the list finds a conversation by its
  // name or by what was said last in it, keeps a pinned one on top, and shows the rest under
  // today / yesterday / earlier. A pin is the gateway's to keep (`sessions.patch {pinned}`).
  const day = 86_400_000;
  const renderSessions = (rows: Array<Record<string, unknown>>) => {
    const stores = createAppStores();
    stores.bots.getState().sessionSnapshot(rows as never);
    render(
      <StoresProvider value={stores}>
        <InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />
      </StoresProvider>,
    );
  };
  const names = () =>
    screen.getAllByTestId("info-session").map((row) => {
      const name = row.querySelector(".info-session__name");
      return name?.textContent ?? "";
    });

  it("会话 finds a conversation by its name or by what was said last in it", async () => {
    const now = Date.now();
    renderSessions([
      { key: "agent:main:main", kind: "direct", updatedAt: now },
      { key: "agent:main:dashboard:work", kind: "direct", updatedAt: now, label: "工作" },
      {
        key: "agent:main:dashboard:lunch",
        kind: "direct",
        updatedAt: now,
        lastMessagePreview: "楼下有家面馆",
      },
    ]);
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    expect(names()).toEqual(["Main conversation", "工作", "楼下有家面馆"]);
    const box = screen.getByTestId("session-search");
    fireEvent.change(box, { target: { value: "工作" } });
    expect(names()).toEqual(["工作"]);
    fireEvent.change(box, { target: { value: "面馆" } });
    expect(names()).toEqual(["楼下有家面馆"]);
    fireEvent.change(box, { target: { value: "不存在的词" } });
    expect(screen.queryByTestId("info-session")).toBeNull();
    expect(screen.getByTestId("session-search-empty").textContent).toBe("No conversation matches.");
    fireEvent.change(box, { target: { value: "  " } });
    expect(names()).toEqual(["Main conversation", "工作", "楼下有家面馆"]);
  });

  it("会话 groups by day, keeps a pinned conversation on top, and pins through sessions.patch", async () => {
    const now = Date.now();
    renderSessions([
      { key: "agent:main:main", kind: "direct", updatedAt: now },
      {
        key: "agent:main:dashboard:work",
        kind: "direct",
        updatedAt: now - 3 * day,
        label: "工作",
        pinned: true,
      },
      { key: "agent:main:dashboard:lunch", kind: "direct", updatedAt: now },
      { key: "agent:main:dashboard:old", kind: "direct", updatedAt: now - day, label: "旧事" },
      { key: "agent:main:dashboard:older", kind: "direct", updatedAt: now - 3 * day },
    ]);
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    const groups = () => screen.getAllByTestId("session-group").map((node) => node.textContent);
    expect(groups()).toEqual(["Pinned", "Today", "Yesterday", "Earlier"]);
    expect(names()).toEqual([
      "工作",
      "Main conversation",
      "New conversation",
      "旧事",
      "New conversation",
    ]);

    const rows = screen.getAllByTestId("info-session");
    // The bot's own conversation is always first: it has nothing to pin.
    expect(within(rows[1]!).queryByTestId("session-pin")).toBeNull();
    const workPin = within(rows[0]!).getByTestId("session-pin");
    expect(workPin.getAttribute("aria-label")).toBe("Unpin session");
    expect(workPin.getAttribute("aria-pressed")).toBe("true");
    const lunchPin = within(rows[2]!).getByTestId("session-pin");
    expect(lunchPin.getAttribute("aria-label")).toBe("Pin session");
    expect(lunchPin.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(lunchPin);
    await waitFor(() => {
      expect(framesOf("sessions.patch").at(-1)?.params).toEqual({
        key: "agent:main:dashboard:lunch",
        pinned: true,
      });
    });
    await answerPending();
    fireEvent.click(workPin);
    await waitFor(() => {
      expect(framesOf("sessions.patch").at(-1)?.params).toEqual({
        key: "agent:main:dashboard:work",
        pinned: false,
      });
    });
  });

  it("新开会话 creates one under the bot and opens it", async () => {
    const navigate = vi.spyOn(appRouter, "navigate").mockImplementation(() => {});
    const stores = createAppStores();
    render(
      <StoresProvider value={stores}>
        <InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />
      </StoresProvider>,
    );
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    fireEvent.click(screen.getByTestId("session-new"));
    await waitFor(() => {
      const frame = sockets
        .last()
        .sentFrames()
        .find((candidate) => (candidate as { method?: string }).method === "sessions.create") as {
        params?: Record<string, unknown>;
      };
      expect(frame?.params).toEqual({ agentId: "main" });
    });
    await answerPending();
    expect(navigate).toHaveBeenLastCalledWith("bot", {
      id: "main",
      session: "agent:main:dashboard:new",
    });
    navigate.mockRestore();
  });

  it("a session is renamed in place; an empty name clears it", async () => {
    const stores = createAppStores();
    stores.bots.getState().sessionSnapshot([
      { key: "agent:main:main", kind: "direct", updatedAt: 5 },
      { key: "agent:main:dashboard:s1", kind: "direct", updatedAt: 10, label: "old name" },
    ]);
    render(
      <StoresProvider value={stores}>
        <InfoPanel botId="main" sessionKey="agent:main:dashboard:s1" runs={[]} />
      </StoresProvider>,
    );
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    fireEvent.click(screen.getByTestId("session-rename"));
    const input = screen
      .getByTestId("session-rename-form")
      .querySelector("input") as HTMLInputElement;
    // The name the user gave, not a derived title, is what the form starts from.
    expect(input.value).toBe("old name");
    fireEvent.change(input, { target: { value: "picker check" } });
    fireEvent.submit(screen.getByTestId("session-rename-form"));
    await waitFor(() => {
      const frame = sockets
        .last()
        .sentFrames()
        .find((candidate) => (candidate as { method?: string }).method === "sessions.patch") as {
        params?: Record<string, unknown>;
      };
      expect(frame?.params).toEqual({ key: "agent:main:dashboard:s1", label: "picker check" });
    });
    await answerPending();
    await waitFor(() => expect(screen.queryByTestId("session-rename-form")).toBeNull());
    // Escape closes the form without asking the gateway.
    fireEvent.click(screen.getByTestId("session-rename"));
    fireEvent.keyDown(document.querySelector(".info-session__input")!, { key: "Escape" });
    expect(screen.queryByTestId("session-rename-form")).toBeNull();
    fireEvent.click(screen.getByTestId("session-rename"));
    fireEvent.change(screen.getByLabelText("Session name"), { target: { value: "   " } });
    fireEvent.submit(screen.getByTestId("session-rename-form"));
    await waitFor(() => {
      const frame = sockets
        .last()
        .sentFrames()
        .filter((candidate) => (candidate as { method?: string }).method === "sessions.patch")
        .at(-1) as { params?: Record<string, unknown> };
      expect(frame?.params).toEqual({ key: "agent:main:dashboard:s1", label: null });
    });
  });

  it("deleting a session asks first, and a refused delete says so", async () => {
    const navigate = vi.spyOn(appRouter, "navigate").mockImplementation(() => {});
    const stores = createAppStores();
    stores.bots.getState().sessionSnapshot([
      { key: "agent:main:main", kind: "direct", updatedAt: 5 },
      { key: "agent:main:dashboard:s1", kind: "direct", updatedAt: 10 },
    ]);
    render(
      <StoresProvider value={stores}>
        <InfoPanel botId="main" sessionKey="agent:main:dashboard:s1" runs={[]} />
      </StoresProvider>,
    );
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));
    fireEvent.click(screen.getByTestId("session-delete"));
    expect(screen.getByTestId("session-delete-ask").textContent).toContain(
      "archives its transcript",
    );
    // 取消 asks nothing.
    fireEvent.click(screen.getByTestId("session-delete-no"));
    expect(screen.queryByTestId("session-delete-ask")).toBeNull();
    expect(
      sockets
        .last()
        .sentFrames()
        .some((frame) => (frame as { method?: string }).method === "sessions.delete"),
    ).toBe(false);

    fireEvent.click(screen.getByTestId("session-delete"));
    fireEvent.click(screen.getByTestId("session-delete-yes"));
    await waitFor(() => {
      expect(framesOf("sessions.delete")).toHaveLength(1);
    });
    const refused = framesOf("sessions.delete")[0]!;
    sockets.last().receive({
      type: "res",
      id: refused.id,
      ok: false,
      error: { code: "FAILED", message: "session is busy" },
    });
    await act(async () => {});
    await waitFor(() => {
      expect(screen.getByTestId("sessions-error").textContent).toContain("session is busy");
    });
    // The question stays: the session was not deleted.
    expect(screen.getByTestId("session-delete-ask")).toBeDefined();
    fireEvent.click(screen.getByTestId("session-delete-yes"));
    await waitFor(() => expect(framesOf("sessions.delete")).toHaveLength(2));
    await answerPending();
    await waitFor(() => expect(screen.queryByTestId("session-delete-ask")).toBeNull());
    // It was the open conversation: back to the bot's own.
    expect(navigate).toHaveBeenLastCalledWith("bot", { id: "main" });
    navigate.mockRestore();
  });

  it("the commands act on the open session: 新话题, 清空上下文 (asks first), 压缩上下文, 停止", async () => {
    const stores = createAppStores();
    stores.bots.getState().sessionSnapshot([
      { key: "agent:main:main", kind: "direct", updatedAt: 5 },
      { key: "agent:main:dashboard:s1", kind: "direct", updatedAt: 10, label: "picker check" },
    ]);
    render(
      <StoresProvider value={stores}>
        <InfoPanel botId="main" sessionKey="agent:main:dashboard:s1" runs={[]} />
      </StoresProvider>,
    );
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Sessions" }));

    fireEvent.click(screen.getByTestId("cmd-new-topic"));
    await waitFor(() => expect(framesOf("sessions.reset")).toHaveLength(1));
    expect(framesOf("sessions.reset")[0]?.params).toEqual({
      key: "agent:main:dashboard:s1",
      reason: "new",
    });
    await answerPending();
    // The same thing `/new` does on the page: the divider stands, nothing to re-pull.
    await waitFor(() => {
      expect(stores.chat.getState().topicDivided).toBe(true);
    });
    expect(stores.chat.getState().reloadAsk).toBe(0);

    // 清空上下文 asks first, like `/reset` in the box.
    fireEvent.click(screen.getByTestId("cmd-reset"));
    expect(screen.getByTestId("cmd-reset-ask").textContent).toContain("Clear this conversation");
    expect(framesOf("sessions.reset")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("cmd-reset-no"));
    expect(screen.queryByTestId("cmd-reset-ask")).toBeNull();
    fireEvent.click(screen.getByTestId("cmd-reset"));
    fireEvent.click(screen.getByTestId("cmd-reset-yes"));
    await waitFor(() => expect(framesOf("sessions.reset")).toHaveLength(2));
    expect(framesOf("sessions.reset")[1]?.params).toEqual({
      key: "agent:main:dashboard:s1",
      reason: "reset",
    });
    await answerPending();
    // The page re-pulls the open conversation's history.
    await waitFor(() => expect(stores.chat.getState().reloadAsk).toBe(1));

    fireEvent.click(screen.getByTestId("cmd-compact"));
    await waitFor(() => expect(framesOf("sessions.compact")).toHaveLength(1));
    expect(framesOf("sessions.compact")[0]?.params).toEqual({ key: "agent:main:dashboard:s1" });
    await answerPending();
    await waitFor(() => {
      expect(screen.getByTestId("sessions-note").textContent).toContain("Not compacted");
    });

    // 停止 is for a run in flight; an idle session has none to stop.
    expect(screen.getByTestId("cmd-stop").hasAttribute("disabled")).toBe(true);
  });

  it("用量 renders the session's tokens, cost and the daily tail", async () => {
    render(<InfoPanel botId="main" sessionKey="agent:main:main" runs={[]} />);
    await handshakeAndAnswer();
    fireEvent.click(screen.getByRole("tab", { name: "Usage" }));
    await answerPending();
    await waitFor(() => {
      expect(screen.getByTestId("info-usage").textContent).toContain("43.2k");
    });
    expect(screen.getByTestId("info-usage").textContent).toContain("$0.0014");
    expect(screen.getAllByTestId("info-usage-day")).toHaveLength(2);
    const usageFrame = sockets
      .last()
      .sentFrames()
      .find((frame) => (frame as { method?: string }).method === "sessions.usage") as {
      params?: { key?: string };
    };
    expect(usageFrame.params?.key).toBe("agent:main:main");
  });
});

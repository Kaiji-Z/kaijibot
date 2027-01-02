// @vitest-environment-options {"url": "http://127.0.0.1:5174/bot?id=main"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import {
  installFakeWebSocket,
  type InstalledFakeWebSocket,
} from "../../test-fixtures/fake-websocket.ts";
import { BotPage } from "./BotPage.tsx";

// T2.5 regression: the history pull fires only after the handshake — a mount-time pull runs
// before the hello and is rejected with "gateway not connected" (the live empty-timeline bug).

let sockets: InstalledFakeWebSocket;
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

const sentMethods = () =>
  sockets
    .last()
    .sentFrames()
    .map((frame) => (frame as { method?: string }).method ?? frame.event);

beforeEach(async () => {
  installFakeStorage("localStorage");
  sockets = installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("zh-CN");
  stores = createAppStores();
  render(
    <StoresProvider value={stores}>
      <BotPage />
    </StoresProvider>,
  );
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  sockets.restore();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("BotPage history pull", () => {
  it("waits for the hello before pulling chat.history", async () => {
    // Mount happens before the socket opens: no requests yet (they would be rejected).
    expect(sentMethods()).not.toContain("chat.history");
    await handshake();
    await waitFor(() => {
      const frames = sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.history");
      expect(frames).toHaveLength(1);
      expect((frames[0] as { params?: { sessionKey?: string } }).params?.sessionKey).toBe(
        "agent:main:main",
      );
    });
    expect(screen.getByTestId("composer")).toBeDefined();
  });

  it("opens the bot's OWN conversation even when a room or subagent session of it was active last", async () => {
    // 2026-12-21: the page took the first session row carrying the bot's id, so `?id=main`
    // opened — and sent into — a room's session or a subagent child whenever one was the most
    // recently active; the bot's own conversation almost never showed.
    act(() => {
      stores.bots.setState((state) => ({
        ...state,
        rows: {
          "agent:main:dashboard:eb02": {
            key: "agent:main:dashboard:eb02",
            kind: "direct",
            updatedAt: 5_000,
          },
          "agent:main:subagent:e776": {
            key: "agent:main:subagent:e776",
            kind: "direct",
            updatedAt: 9_000,
          },
        },
      }));
    });
    await handshake();
    await waitFor(() => {
      const frames = sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.history");
      expect(frames).toHaveLength(1);
      expect((frames[0] as { params?: { sessionKey?: string } }).params?.sessionKey).toBe(
        "agent:main:main",
      );
    });
    const subscribe = sockets
      .last()
      .sentFrames()
      .find((frame) => (frame as { method?: string }).method === "sessions.messages.subscribe");
    expect((subscribe as { params?: { key?: string } }).params?.key).toBe("agent:main:main");
  });

  it("a session the gateway left `running` after a stop is not believed once the transcript says the turn was stopped", async () => {
    // 2026-12-22 03:33 (evidence R37): `chat.abort` answered, an `aborted` row landed, but no
    // lifecycle end followed and `sessions.list` kept saying `running` — the page showed the bot
    // at work, typing dots and all, for as long as it stayed open.
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
      stores.bots.getState().sessionSnapshot([
        {
          key: "agent:main:main",
          kind: "direct",
          updatedAt: 7300,
          status: "running",
          startedAt: 1000,
        },
      ]);
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as { type?: string; id?: string; method?: string };
      if (frame.type === "req" && frame.method === "chat.history") {
        socket.receive({
          type: "res",
          id: frame.id ?? "",
          ok: true,
          payload: {
            messages: [
              { role: "user", content: "读一遍", timestamp: 1000 },
              {
                role: "assistant",
                content: [
                  { type: "toolCall", id: "c1", name: "read", arguments: { path: "AGENTS.md" } },
                ],
                stopReason: "toolUse",
                timestamp: 1010,
                durationMs: 4000,
              },
              {
                role: "toolResult",
                content: "# AGENTS.md",
                toolCallId: "c1",
                toolName: "read",
                timestamp: 5010,
              },
              {
                role: "assistant",
                content: [],
                stopReason: "aborted",
                timestamp: 7100,
                durationMs: 177,
              },
            ],
          },
        });
      }
    };
    await handshake();
    await waitFor(() => {
      expect(document.querySelector(".page-bot__status")?.getAttribute("data-state")).toBe("idle");
    });
    expect(screen.queryByTestId("timeline-typing")).toBeNull();
    expect(stores.bots.getState().runs["settled:agent:main:main"]).toMatchObject({
      state: "aborted",
      endedAt: 7277,
    });
    // The turn keeps its mark after the reload, and nothing is left in progress.
    expect(screen.getByTestId("activity-toggle").textContent).toContain("已停止");
    expect(screen.getByTestId("activity-block").getAttribute("data-state")).toBe("aborted");
  });
});

describe("BotPage composer chips", () => {
  it("show the session row's own model and thinking level, with no draft typed yet", async () => {
    // 2026-12-22 (operator: the chips showed constants). After a reload the level picked with
    // /think and the model picked in the composer live on the session row; the page hands both
    // to the composer. The row may carry the model as an id next to its provider.
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
      stores.bots.getState().sessionSnapshot([
        {
          key: "agent:main:main",
          kind: "direct",
          updatedAt: 100,
          thinkingLevel: "high",
          modelProvider: "zai",
          model: "glm-5.1",
        },
      ]);
    });
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.1");
    });
    expect(screen.getByTestId("composer-think").textContent).toContain("high");
    // The model is the session's own, not the bot's — so the way back to the default is offered.
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    await waitFor(() => {
      expect(screen.getByTestId("model-option-default").textContent).toContain("zai/glm-5.3-flash");
    });
  });

  it("a session with no model of its own shows the bot's model", async () => {
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
    });
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-model-chip").textContent).toContain("zai/glm-5.3-flash");
    });
  });

  it("a conversation switched to a vendor before its first message shows that vendor on the chip, and offers the way back", async () => {
    // C2 (.goal/SPEC-antigravity-quota.md): the conversation was switched to the vendor's agent
    // and has no session there yet. The page asks the gateway where the conversation runs
    // (`acp.session.models`); the chip says the vendor — and the model once its session runs.
    // 恢复默认 is offered: it names the bot's model and takes the conversation back.
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as { type?: string; id?: string; method?: string };
      if (frame.type !== "req") {
        return;
      }
      const answer = (payload: unknown) =>
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload });
      if (frame.method === "acp.session.models") {
        answer({
          conversation: "switched",
          backend: "antigravity",
          current: null,
          models: [],
          reason: "ACP_SESSION_NOT_FOUND",
        });
      } else if (frame.method === "acp.backend.models") {
        // No session yet: the picker reads the vendor's models for this conversation — a probe —
        // and the vendor cannot be read here.
        answer({
          ok: false,
          backend: "antigravity",
          models: [],
          reason: "ACP_SESSION_INIT_FAILED",
          message: "Antigravity is not signed in on this machine.",
          doctor: {
            ok: false,
            code: "AGY_SIGN_IN_REQUIRED",
            message: "Antigravity is not signed in on this machine.",
          },
        });
      } else if (frame.method === "models.list") {
        answer({
          models: [{ provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" }],
        });
      } else if (frame.method === "auth.listProviderStatus") {
        answer({ providers: ["zai"] });
      } else if (frame.method === "config.get") {
        answer({ exists: true, valid: true, hash: "h1", resolved: {} });
      }
    };
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-model-chip").textContent).toContain("antigravity");
    });
    expect(screen.getByTestId("composer-model-chip").textContent).not.toContain("zai/glm");
    fireEvent.click(screen.getByTestId("composer-model-chip"));
    // The vendor is an agent of the picker's top row (2027-01-02), the one in use.
    await waitFor(() => {
      expect(screen.getByTestId("model-agent-antigravity")).toBeDefined();
    });
    expect(screen.getByTestId("model-agent-antigravity").getAttribute("aria-selected")).toBe(
      "true",
    );
    // The way back: the bot's model, by name.
    expect(screen.getByTestId("model-option-default").textContent).toContain("zai/glm-5.3-flash");
    // 「先读后搬」: with no session yet the models are read for this conversation; a vendor that
    // cannot be read says why, with the way on.
    await waitFor(() => {
      expect(screen.getByTestId("model-backend-unavailable")).toBeDefined();
    });
    expect(screen.getByTestId("model-backend-unavailable").textContent).toContain("Antigravity");
    expect(screen.getByTestId("model-backend-sign-in")).toBeDefined();
  });

  it("a thinking pick reaches the chip through the gateway's flat sessions.changed frame", async () => {
    // 2026-12-22 (live capture on the isolated gateway): `sessions.patch` is answered and then
    // the gateway broadcasts `sessions.changed` with the row's fields FLAT beside `sessionKey`
    // — no `key`, nothing nested under `session` (the chat pipeline's shape). The store dropped
    // that frame, so a pick never reached the row and the chip could only show a copy of its own.
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
      stores.bots
        .getState()
        .sessionSnapshot([{ key: "agent:main:main", kind: "direct", updatedAt: 100 }]);
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as {
        type?: string;
        id?: string;
        method?: string;
        params?: { thinkingLevel?: string };
      };
      if (frame.type === "req" && frame.method === "sessions.patch") {
        socket.receive({
          type: "res",
          id: frame.id ?? "",
          ok: true,
          payload: { ok: true, key: "agent:main:main" },
        });
        // The connection hands every event to the stores (main.tsx wires `emit` to
        // `stores.dispatch`); a test socket has no such hook, so the frame goes in the same way.
        stores.dispatch({
          type: "event",
          event: "sessions.changed",
          payload: {
            sessionKey: "agent:main:main",
            reason: "patch",
            ts: 200,
            updatedAt: 200,
            sessionId: "s1",
            kind: "direct",
            thinkingLevel: frame.params?.thinkingLevel,
            modelProvider: "zai",
            model: "glm-5.3-flash",
          },
        });
      }
    };
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-think").textContent).toContain("auto");
    });
    fireEvent.click(screen.getByTestId("composer-think"));
    fireEvent.click(screen.getByRole("button", { name: "high" }));
    await waitFor(() => {
      expect(screen.getByTestId("composer-think").textContent).toContain("high");
    });
    // The row itself holds the level now, the way a reload will find it.
    expect(stores.bots.getState().rows["agent:main:main"]?.thinkingLevel).toBe("high");
  });
});

describe("BotPage session title", () => {
  it("a session other than the bot's own is named in the header; the bot's own is not", async () => {
    // 2026-12-22 (operator: the rail picks a bot's sessions): the header says which
    // conversation is open — the name the user gave, else what the gateway titled it.
    act(() => {
      stores.bots.getState().agentList({
        bots: [{ id: "main", name: "main", model: { primary: "zai/glm-5.3-flash" } }],
        defaultId: "main",
      });
      stores.bots.getState().sessionSnapshot([
        { key: "agent:main:main", kind: "direct", updatedAt: 5 },
        {
          key: "agent:main:dashboard:s1",
          kind: "direct",
          updatedAt: 10,
          label: "picker check",
          modelProvider: "zai",
          model: "glm-5.3-flash",
        },
        {
          key: "agent:main:dashboard:s2",
          kind: "direct",
          updatedAt: 11,
          lastMessagePreview: "帮我看一下 /reset 的行为",
          modelProvider: "zai",
          model: "glm-5.3-flash",
        },
      ]);
    });
    await handshake();
    expect(screen.queryByTestId("page-session-title")).toBeNull();
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:dashboard:s1" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("page-session-title").textContent).toBe("picker check");
    });
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:dashboard:s2" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("page-session-title").textContent).toBe("帮我看一下 /reset 的行为");
    });
    act(() => {
      appRouter.navigate("bot", { id: "main" });
    });
    await waitFor(() => {
      expect(screen.queryByTestId("page-session-title")).toBeNull();
    });
  });
});

describe("BotPage conversation state", () => {
  it("a side conversation is not 「running」 because the bot's own conversation is", async () => {
    // Review 2026-12-23: the composer's mode, the stop bar and the question card read the BOT's
    // state — every conversation of it. With the bot's own conversation busy, a side
    // conversation's composer went into steer mode: each message left as sessions.steer into an
    // idle session.
    // The rows' times are this test's own; the page reads a `running` row against the clock
    // (a row older than any run can last is not believed), so the clock is the rows' too.
    vi.useFakeTimers({ now: 9_500, toFake: ["Date"] });
    await handshake();
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:dashboard:s1" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("page-session-title")).toBeTruthy();
    });
    act(() => {
      stores.bots.setState((state) => ({
        ...state,
        rows: {
          ...state.rows,
          "agent:main:main": {
            key: "agent:main:main",
            kind: "direct",
            updatedAt: 9_000,
            status: "running",
            startedAt: 9_000,
          },
        },
      }));
    });
    // The header chip says how the bot is doing…
    await waitFor(() => {
      expect(document.querySelector(".page-bot__status")?.getAttribute("data-state")).toBe(
        "working",
      );
    });
    // …and this conversation's own composer sends a new message: no steer/queue chips, no bar
    // offering another conversation's stop.
    expect(document.querySelector(".composer__modes")).toBeNull();
    expect(screen.queryByTestId("current-step-bar")).toBeNull();
  });
});

// 重新生成 (chat-parity C1, 2026-12-28): an idle conversation's last reply offers to ask again;
// the words of its turn go out by `chat.send` — the road a failed turn's 重试 takes — and the
// reply that was stays.
describe("BotPage 重新生成", () => {
  const history = {
    messages: [
      { role: "user", content: "周末去哪儿？", timestamp: 1000, messageId: "u1" },
      {
        role: "assistant",
        content: [{ type: "text", text: "公园。" }],
        timestamp: 2000,
        messageId: "a1",
      },
    ],
  };
  const sent = (method: string) =>
    sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === method);

  async function openIdle() {
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    });
    // The router is module state: an earlier test left the bot on a side conversation.
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:main" });
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as { type?: string; id?: string; method?: string };
      if (frame.type === "req" && frame.method === "chat.history") {
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: history });
      }
    };
    await handshake();
  }

  it("the last reply offers it; a click sends the turn's words again and the reply stays", async () => {
    await openIdle();
    const button = await screen.findByTestId("regenerate-button");
    expect(button.getAttribute("aria-label")).toBe("重新生成");

    fireEvent.click(button);
    await waitFor(() => {
      expect(sent("chat.send")).toHaveLength(1);
    });
    const send = sent("chat.send")[0] as {
      params?: { sessionKey?: string; message?: string; idempotencyKey?: string };
    };
    expect(send.params).toMatchObject({ sessionKey: "agent:main:main", message: "周末去哪儿？" });
    expect(send.params?.idempotencyKey).toEqual(expect.stringMatching(/^ui-/));
    // Nothing was removed to ask again: the reply is still on the page.
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
    expect(screen.getByText("公园。")).toBeDefined();
  });

  it("while the conversation runs, no reply offers it", async () => {
    vi.useFakeTimers({ now: 3_500, toFake: ["Date"] });
    await openIdle();
    await screen.findByTestId("regenerate-button");
    act(() => {
      stores.bots.setState((state) => ({
        ...state,
        rows: {
          ...state.rows,
          "agent:main:main": {
            key: "agent:main:main",
            kind: "direct",
            updatedAt: 3_000,
            status: "running",
            startedAt: 3_000,
          },
        },
      }));
    });
    await waitFor(() => {
      expect(screen.queryByTestId("regenerate-button")).toBeNull();
    });
  });
});

// 草稿 (chat-parity C5, 2026-12-28): words typed and not sent outlive the page. The page is
// closed with a half-written message in the box and opened again — the same browser storage, a
// new app — and the box holds the words where the user left off.
describe("BotPage 草稿", () => {
  const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement;

  async function openFresh() {
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    });
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:main" });
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as { type?: string; id?: string; method?: string };
      if (frame.type === "req" && frame.method === "chat.history") {
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: { messages: [] } });
      }
    };
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-input")).toBeDefined();
    });
  }

  it("words not yet sent are back in the box when the page is opened again", async () => {
    await openFresh();
    expect(input().value).toBe("");
    fireEvent.change(input(), { target: { value: "周末想去看展，" } });
    expect(input().value).toBe("周末想去看展，");

    // Closed, then opened again: nothing of the old app is left but the browser's storage.
    cleanup();
    stores = createAppStores();
    render(
      <StoresProvider value={stores}>
        <BotPage />
      </StoresProvider>,
    );
    await openFresh();
    await waitFor(() => {
      expect(input().value).toBe("周末想去看展，");
    });
    // And it is still only a draft: nothing went out for it.
    expect(
      sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.send"),
    ).toHaveLength(0);
  });

  it("another conversation's box is not this one's", async () => {
    await openFresh();
    fireEvent.change(input(), { target: { value: "只属于主线对话" } });
    cleanup();
    stores = createAppStores();
    render(
      <StoresProvider value={stores}>
        <BotPage />
      </StoresProvider>,
    );
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    });
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:dashboard:other" });
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as { type?: string; id?: string; method?: string };
      if (frame.type === "req" && frame.method === "chat.history") {
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: { messages: [] } });
      }
    };
    await handshake();
    await waitFor(() => {
      expect(screen.getByTestId("composer-input")).toBeDefined();
    });
    expect(input().value).toBe("");
  });
});

// 编辑重发 (chat-parity C2, 2026-12-28): the last message the user sent offers to go back into
// the box; what is sent after is a new turn, and the old words stay on the page — nothing stored
// is rewritten.
describe("BotPage 编辑重发", () => {
  const history = {
    messages: [
      { role: "user", content: "周末去哪儿？", timestamp: 1000, messageId: "u1" },
      {
        role: "assistant",
        content: [{ type: "text", text: "公园。" }],
        timestamp: 2000,
        messageId: "a1",
      },
      { role: "user", content: "那吃饭呢？", timestamp: 3000, messageId: "u2" },
      {
        role: "assistant",
        content: [{ type: "text", text: "楼下有家面馆。" }],
        timestamp: 4000,
        messageId: "a2",
      },
    ],
  };
  const sent = (method: string) =>
    sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === method);
  const input = () => screen.getByTestId("composer-input") as HTMLTextAreaElement;

  async function openIdle() {
    act(() => {
      stores.bots.getState().agentList({ bots: [{ id: "main", name: "main" }], defaultId: "main" });
    });
    act(() => {
      appRouter.navigate("bot", { id: "main", session: "agent:main:main" });
    });
    const socket = sockets.last();
    socket.onSend = (raw: string) => {
      const frame = JSON.parse(raw) as { type?: string; id?: string; method?: string };
      if (frame.type === "req" && frame.method === "chat.history") {
        socket.receive({ type: "res", id: frame.id ?? "", ok: true, payload: history });
      }
    };
    await handshake();
  }

  it("the last user message offers it; a click puts its words in the box, ready to be changed", async () => {
    await openIdle();
    const button = await screen.findByTestId("edit-button");
    expect(button.getAttribute("aria-label")).toBe("编辑");
    // On the last user bubble only.
    const users = screen.getAllByTestId("user-bubble");
    expect(users).toHaveLength(2);
    expect(users[0]?.querySelector("[data-testid='edit-button']")).toBeNull();
    expect(users[1]?.querySelector("[data-testid='edit-button']")).toBe(button);

    fireEvent.click(button);
    await waitFor(() => {
      expect(input().value).toBe("那吃饭呢？");
    });
    expect(document.activeElement).toBe(input());
    // Nothing went out and nothing came off the page.
    expect(sent("chat.send")).toHaveLength(0);
    expect(screen.getAllByTestId("user-bubble")).toHaveLength(2);
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(2);
  });

  it("the changed words go out as a new turn; the old message stays", async () => {
    await openIdle();
    fireEvent.click(await screen.findByTestId("edit-button"));
    await waitFor(() => {
      expect(input().value).toBe("那吃饭呢？");
    });
    fireEvent.change(input(), { target: { value: "那吃饭呢？想吃辣的" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => {
      expect(sent("chat.send")).toHaveLength(1);
    });
    const send = sent("chat.send")[0] as { params?: { message?: string } };
    expect(send.params?.message).toBe("那吃饭呢？想吃辣的");
    // The old words are still a message of the conversation.
    expect(screen.getByText("那吃饭呢？")).toBeDefined();
  });

  it("while the conversation runs, no message offers it", async () => {
    vi.useFakeTimers({ now: 5_500, toFake: ["Date"] });
    await openIdle();
    await screen.findByTestId("edit-button");
    act(() => {
      stores.bots.setState((state) => ({
        ...state,
        rows: {
          ...state.rows,
          "agent:main:main": {
            key: "agent:main:main",
            kind: "direct",
            updatedAt: 5_000,
            status: "running",
            startedAt: 5_000,
          },
        },
      }));
    });
    await waitFor(() => {
      expect(screen.queryByTestId("edit-button")).toBeNull();
    });
  });
});

// U3 (.goal/SPEC-needs-you-activity.md §3): a named Control UI user's own conversation is
// `agent:<bot>:ui:<id>`; the page derives it from the current user, not a fixed :main.
describe("BotPage with a named Control UI user", () => {
  it("pulls and subscribes the user's own conversation, agent:main:ui:<id>", async () => {
    window.history.replaceState(null, "", "/bot?id=main");
    act(() => {
      stores.uiUser.setState({ current: { id: "kaiji", name: "Kaiji" }, loaded: true });
    });
    await handshake();
    await waitFor(() => {
      const history = sockets
        .last()
        .sentFrames()
        .filter((frame) => (frame as { method?: string }).method === "chat.history");
      expect(history).toHaveLength(1);
      expect((history[0] as { params?: { sessionKey?: string } }).params?.sessionKey).toBe(
        "agent:main:ui:kaiji",
      );
    });
    const subscribe = sockets
      .last()
      .sentFrames()
      .find((frame) => (frame as { method?: string }).method === "sessions.messages.subscribe");
    expect((subscribe as { params?: { key?: string } }).params?.key).toBe("agent:main:ui:kaiji");
  });
});

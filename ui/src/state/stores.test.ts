import { describe, expect, it } from "vitest";
import { CONNECTION_GAP_EVENT } from "../app/gateway-connection.ts";
import { gatewayEventBus } from "../gateway/event-bus.ts";
import type { GatewayFrame } from "../gateway/frames.ts";
import type { GatewayEventFrame } from "../gateway/gateway.ts";
import { timelineOf } from "./chatStore.ts";
import { createAppStores } from "./stores.ts";

const frame = (event: string, payload: Record<string, unknown>): GatewayFrame => ({
  type: "event",
  event,
  payload,
});

describe("createAppStores", () => {
  it("dispatch runs one frame through the bus, the bots store and the activity buffer", () => {
    const stores = createAppStores();
    const seen: GatewayEventFrame[] = [];
    const off = gatewayEventBus.on("agent", (_payload, delivered) => {
      seen.push(delivered);
    });
    stores.dispatch(
      frame("agent", {
        runId: "r1",
        sessionKey: "agent:main:main",
        stream: "lifecycle",
        data: { phase: "start" },
      }),
    );
    off();
    expect(seen).toHaveLength(1);
    // The store actions live behind getState() — this is the regression for calling them
    // as properties of the zustand bound store (which only carries getState/setState).
    expect(stores.bots.getState().runs["r1"]?.state).toBe("running");
    expect(stores.activity.items()).toHaveLength(1);
  });

  it("noise frames reach nothing but the bus; onGap fires its own handlers once per gap", () => {
    const stores = createAppStores();
    stores.dispatch(frame("tick", {}));
    expect(stores.bots.getState().runs).toEqual({});
    expect(stores.activity.items()).toHaveLength(0);
    let fired = 0;
    const off = stores.onGap(() => {
      fired += 1;
    });
    gatewayEventBus.emit(frame(CONNECTION_GAP_EVENT, {}));
    off();
    expect(fired).toBe(1);
  });

  it("a chat frame is never a row: only `session.message` lands in the conversation", () => {
    // Found 2026-12-26: every streamed delta was merged into the chat store's rows as an
    // id-less assistant row — the "saves of a streaming message" the timeline hides are these —
    // and the final frame landed a second copy of the reply beside the gateway's own row.
    const stores = createAppStores();
    stores.chat.setState((state) => ({ ...state, sessionKey: "agent:main:main" }));
    const chat = (state: string, text: string) =>
      frame("chat", {
        runId: "r1",
        sessionKey: "agent:main:main",
        state,
        message: { role: "assistant", content: [{ type: "text", text }] },
      });
    stores.dispatch(chat("delta", "你好"));
    stores.dispatch(chat("delta", "你好，有什么"));
    stores.dispatch(chat("final", "你好，有什么可以帮你？"));
    expect(stores.chat.getState().rows).toEqual([]);
    expect(stores.chat.getState().finals["r1"]?.text).toBe("你好，有什么可以帮你？");

    stores.dispatch(
      frame("session.message", {
        sessionKey: "agent:main:main",
        messageId: "a1",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "你好，有什么可以帮你？" }],
        },
      }),
    );
    expect(stores.chat.getState().rows).toHaveLength(1);
  });

  it("a stream the page did not see start names its run: the run exists from its first words", () => {
    // The page opened — or was reloaded — mid-run. No lifecycle `start` came, so no run stood
    // for the reply's final to land on (found 2026-12-26: only the streamed frame's own copy
    // in the rows showed it, a copy nothing should have kept).
    const stores = createAppStores();
    stores.dispatch(
      frame("chat", {
        runId: "r9",
        sessionKey: "agent:main:main",
        state: "delta",
        message: { role: "assistant", timestamp: 500, content: [{ type: "text", text: "回" }] },
      }),
    );
    expect(stores.bots.getState().runs["r9"]).toMatchObject({
      sessionKey: "agent:main:main",
      startedAt: 500,
      state: "running",
    });
    // A run the page knows is left as it is.
    stores.dispatch(
      frame("agent", {
        runId: "r1",
        sessionKey: "agent:main:main",
        stream: "lifecycle",
        data: { phase: "start" },
        ts: 600,
      }),
    );
    stores.dispatch(
      frame("chat", {
        runId: "r1",
        sessionKey: "agent:main:main",
        state: "delta",
        message: { role: "assistant", timestamp: 700, content: [{ type: "text", text: "答" }] },
      }),
    );
    expect(stores.bots.getState().runs["r1"]?.startedAt).toBe(600);
  });

  it("a final for a run the page never saw stands as a run that is over: the reply has its place", () => {
    // Opened — or reloaded — while the reply was ending: no lifecycle `start` and no delta
    // came, and the lifecycle `end` (the gateway sends it first) named a run the page did not
    // know. The final alone carries the reply until the gateway's row of it lands (found
    // 2026-12-26: with streamed frames no longer landing as rows, nothing showed it until then).
    const stores = createAppStores();
    stores.chat.setState((state) => ({ ...state, sessionKey: "agent:main:main" }));
    stores.dispatch(
      frame("agent", {
        runId: "r7",
        sessionKey: "agent:main:main",
        stream: "lifecycle",
        data: { phase: "end" },
        ts: 900,
      }),
    );
    stores.dispatch(
      frame("chat", {
        runId: "r7",
        sessionKey: "agent:main:main",
        state: "final",
        message: {
          role: "assistant",
          timestamp: 900,
          content: [{ type: "text", text: "看完了。" }],
        },
      }),
    );
    const run = stores.bots.getState().runs["r7"];
    expect(run).toMatchObject({ sessionKey: "agent:main:main", state: "done", endedAt: 900 });
    const entries = timelineOf(stores.chat.getState(), run ? [run] : []);
    expect(entries.map((entry) => entry.kind)).toEqual(["message"]);
    expect(entries[0]).toMatchObject({ role: "assistant", text: "看完了。" });

    // A run the page knows is left as it is: its own lifecycle ends it.
    stores.dispatch(
      frame("agent", {
        runId: "r1",
        sessionKey: "agent:main:main",
        stream: "lifecycle",
        data: { phase: "start" },
        ts: 1000,
      }),
    );
    stores.dispatch(
      frame("chat", {
        runId: "r1",
        sessionKey: "agent:main:main",
        state: "final",
        message: { role: "assistant", timestamp: 1100, content: [{ type: "text", text: "好。" }] },
      }),
    );
    expect(stores.bots.getState().runs["r1"]).toMatchObject({ state: "running", startedAt: 1000 });
  });
});

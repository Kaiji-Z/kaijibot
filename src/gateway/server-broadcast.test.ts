import { describe, expect, it, vi } from "vitest";
import { GATEWAY_CLIENT_CAPS } from "./protocol/client-info.js";
import type { GatewayBroadcastOpts } from "./server-broadcast.js";
import { createGatewayBroadcaster } from "./server-broadcast.js";
import type { GatewayWsClient } from "./server/ws-types.js";

// One event, two encodings (2026-12-27): a connection that declared `chat-deltas` gets the
// variant of a `chat` delta (the new words and their offset); every other connection gets the
// frame it always got. Both are the same event — one `seq` — so a client's view of the event
// stream stays whole whichever encoding it reads.

type SentFrame = {
  type: string;
  event: string;
  payload: unknown;
  seq?: number;
};

function makeClient(connId: string, caps?: string[]) {
  const socket = { bufferedAmount: 0, send: vi.fn(), close: vi.fn() };
  const client: GatewayWsClient = {
    socket: socket as unknown as GatewayWsClient["socket"],
    connect: { role: "operator", scopes: ["operator.admin"], caps } as GatewayWsClient["connect"],
    connId,
    usesSharedGatewayAuth: false,
  };
  return { client, socket };
}

const sent = (socket: { send: ReturnType<typeof vi.fn> }): SentFrame[] =>
  socket.send.mock.calls.map(([frame]) => JSON.parse(frame as string) as SentFrame);

const CHAT_DELTA = {
  state: "delta",
  runId: "run-1",
  message: { role: "assistant", content: [{ type: "text", text: "今天天气" }] },
};
const CHAT_DELTA_VARIANT = {
  state: "delta",
  runId: "run-1",
  delta: { from: 2, text: "天气" },
};
const forChatDeltas = (payload: unknown): GatewayBroadcastOpts => ({
  dropIfSlow: true,
  forCap: { cap: GATEWAY_CLIENT_CAPS.CHAT_DELTAS, payload },
});

describe("gateway broadcaster: one event, an encoding per audience", () => {
  it("the cap's connections get the variant, the rest the common frame, under one seq", () => {
    const legacy = makeClient("legacy");
    const ui = makeClient("ui", [GATEWAY_CLIENT_CAPS.TOOL_EVENTS, GATEWAY_CLIENT_CAPS.CHAT_DELTAS]);
    const anotherUi = makeClient("ui-2", [GATEWAY_CLIENT_CAPS.CHAT_DELTAS]);
    const { broadcast } = createGatewayBroadcaster({
      clients: new Set([legacy.client, ui.client, anotherUi.client]),
    });

    broadcast("chat", CHAT_DELTA, forChatDeltas(CHAT_DELTA_VARIANT));

    expect(sent(legacy.socket)).toEqual([
      { type: "event", event: "chat", payload: CHAT_DELTA, seq: 1, stateVersion: undefined },
    ]);
    for (const socket of [ui.socket, anotherUi.socket]) {
      expect(sent(socket)).toEqual([
        {
          type: "event",
          event: "chat",
          payload: CHAT_DELTA_VARIANT,
          seq: 1,
          stateVersion: undefined,
        },
      ]);
    }
  });

  it("a null variant leaves the cap's connections out of the event and serves the rest", () => {
    const legacy = makeClient("legacy");
    const ui = makeClient("ui", [GATEWAY_CLIENT_CAPS.CHAT_DELTAS]);
    const { broadcast } = createGatewayBroadcaster({
      clients: new Set([legacy.client, ui.client]),
    });
    const assistant = { runId: "run-1", seq: 7, stream: "assistant", data: { text: "今天天气" } };

    broadcast("agent", assistant, forChatDeltas(null));

    expect(sent(legacy.socket).map((frame) => frame.payload)).toEqual([assistant]);
    expect(ui.socket.send).not.toHaveBeenCalled();
  });

  it("the common frame goes out even where no connection declared the cap", () => {
    const legacy = makeClient("legacy");
    const { broadcast } = createGatewayBroadcaster({ clients: new Set([legacy.client]) });

    broadcast("chat", CHAT_DELTA, forChatDeltas(CHAT_DELTA_VARIANT));

    expect(sent(legacy.socket).map((frame) => frame.payload)).toEqual([CHAT_DELTA]);
  });

  it("a cap's connection that is slow is skipped like any other under dropIfSlow", () => {
    const ui = makeClient("ui", [GATEWAY_CLIENT_CAPS.CHAT_DELTAS]);
    ui.socket.bufferedAmount = Number.MAX_SAFE_INTEGER;
    const { broadcast } = createGatewayBroadcaster({ clients: new Set([ui.client]) });

    broadcast("chat", CHAT_DELTA, forChatDeltas(CHAT_DELTA_VARIANT));

    expect(ui.socket.send).not.toHaveBeenCalled();
    expect(ui.socket.close).not.toHaveBeenCalled();
  });

  it("a broadcast without a variant is what it was: one frame for all", () => {
    const legacy = makeClient("legacy");
    const ui = makeClient("ui", [GATEWAY_CLIENT_CAPS.CHAT_DELTAS]);
    const { broadcast } = createGatewayBroadcaster({
      clients: new Set([legacy.client, ui.client]),
    });
    const final = { state: "final", runId: "run-1", message: { content: [{ text: "今天天气" }] } };

    broadcast("chat", final);

    expect(sent(legacy.socket)).toEqual(sent(ui.socket));
    expect(sent(ui.socket)[0]?.payload).toEqual(final);
  });
});

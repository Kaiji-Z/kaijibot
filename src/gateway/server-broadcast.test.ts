import { describe, expect, it, vi } from "vitest";
import { READ_SCOPE } from "./method-scopes.js";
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

// A numbered event a connection is left out of — by a capability it declared, or by its
// scopes — never happened on its stream and must not read as a miss. The Control UI declared
// `chat-deltas` on 2026-12-27; from then on every per-token `agent` event it did not get still
// took a `seq`, so the next frame it did get was a number ahead, its gap check fired on every
// delta, and it re-pulled five lists per tick (lab 2026-12-28: 34 pulls in a 6 s reply). The
// next frame tells it how many came before, under the event's one `seq`. Being left out by its
// scopes counts for a connection only when it said it reads the note (`withheld`, or a
// capability whose own left-out events ride on it): any other client keeps the gap it always
// had, for it validates a frame against its schema and would drop one it does not know.
describe("gateway broadcaster: an event withheld from a connection is not a gap on its stream", () => {
  it("the next frame a connection withheld from receives says how many came before it", () => {
    const legacy = makeClient("legacy");
    const ui = makeClient("ui", [GATEWAY_CLIENT_CAPS.CHAT_DELTAS]);
    const { broadcast } = createGatewayBroadcaster({
      clients: new Set([legacy.client, ui.client]),
    });

    broadcast("agent", { stream: "assistant" }, forChatDeltas(null));
    broadcast("agent", { stream: "assistant" }, forChatDeltas(null));
    broadcast("chat", CHAT_DELTA, forChatDeltas(CHAT_DELTA_VARIANT));

    // The connection that saw everything is told nothing.
    expect(sent(legacy.socket).at(-1)).toEqual({
      type: "event",
      event: "chat",
      payload: CHAT_DELTA,
      seq: 3,
      stateVersion: undefined,
    });
    // The connection left out of two says so on the frame after them: the same seq, plus the count.
    expect(sent(ui.socket)).toEqual([
      {
        type: "event",
        event: "chat",
        payload: CHAT_DELTA_VARIANT,
        seq: 3,
        stateVersion: undefined,
        withheld: 2,
      },
    ]);
    // Said once.
    broadcast("health", { ok: true });
    expect(sent(ui.socket).at(-1)).not.toHaveProperty("withheld");
    expect(sent(ui.socket).at(-1)?.seq).toBe(4);
  });

  it("one outside an event's scopes is told when it said it reads the note: the event took a seq it never received", () => {
    const admin = makeClient("admin");
    const reader = makeClient("reader", [GATEWAY_CLIENT_CAPS.WITHHELD]);
    reader.client.connect = {
      role: "operator",
      scopes: [READ_SCOPE],
      caps: [GATEWAY_CLIENT_CAPS.WITHHELD],
    } as never;
    const { broadcast } = createGatewayBroadcaster({
      clients: new Set([admin.client, reader.client]),
    });

    broadcast("device.pair.requested", { id: "pair-1" });
    broadcast("health", { ok: true });

    // The admin sees both. The read-scoped connection never got the pairing event, but its
    // `seq` was spent: the next frame it reads says so, so its gap check passes over it.
    expect(sent(admin.socket).at(-1)).not.toHaveProperty("withheld");
    expect(sent(reader.socket)).toEqual([
      {
        type: "event",
        event: "health",
        payload: { ok: true },
        seq: 2,
        stateVersion: undefined,
        withheld: 1,
      },
    ]);
  });

  it("one that declared nothing is left as it always was: an older client would drop the frame", () => {
    const reader = makeClient("reader");
    reader.client.connect = { role: "operator", scopes: [READ_SCOPE], caps: [] } as never;
    const { broadcast } = createGatewayBroadcaster({ clients: new Set([reader.client]) });

    broadcast("device.pair.requested", { id: "pair-1" });
    broadcast("health", { ok: true });

    // No note: told, a client built before the field existed would fail the frame against its
    // schema and lose it — worse than the gap it has always read.
    expect(sent(reader.socket)).toEqual([
      { type: "event", event: "health", payload: { ok: true }, seq: 2, stateVersion: undefined },
    ]);
  });

  it("both ways a connection is left out — capability and scope — add up on its next frame", () => {
    const readerUi = makeClient("reader-ui", [GATEWAY_CLIENT_CAPS.CHAT_DELTAS]);
    readerUi.client.connect = {
      role: "operator",
      scopes: [READ_SCOPE],
      caps: [GATEWAY_CLIENT_CAPS.CHAT_DELTAS],
    } as never;
    const { broadcast } = createGatewayBroadcaster({ clients: new Set([readerUi.client]) });

    broadcast("agent", { stream: "assistant" }, forChatDeltas(null));
    broadcast("device.pair.requested", { id: "pair-1" });
    broadcast("chat", CHAT_DELTA, forChatDeltas(CHAT_DELTA_VARIANT));

    expect(sent(readerUi.socket)).toEqual([
      {
        type: "event",
        event: "chat",
        payload: CHAT_DELTA_VARIANT,
        seq: 3,
        stateVersion: undefined,
        withheld: 2,
      },
    ]);
  });

  it("a frame dropped from a slow connection is a miss: the note went down with it", () => {
    const ui = makeClient("ui", [GATEWAY_CLIENT_CAPS.CHAT_DELTAS]);
    const { broadcast } = createGatewayBroadcaster({ clients: new Set([ui.client]) });

    broadcast("agent", { stream: "assistant" }, forChatDeltas(null));
    ui.socket.bufferedAmount = Number.MAX_SAFE_INTEGER;
    broadcast("chat", CHAT_DELTA, forChatDeltas(CHAT_DELTA_VARIANT));
    ui.socket.bufferedAmount = 0;
    broadcast("health", { ok: true });

    // seq 1 was withheld and seq 2 was dropped; the note for 1 was on the dropped frame.
    expect(sent(ui.socket)).toEqual([
      { type: "event", event: "health", payload: { ok: true }, seq: 3, stateVersion: undefined },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import type { AgentEventPayload } from "../gateway/frames.ts";
import type { ChatMessageRow } from "../rpc/chat.ts";
import type { RoomSource } from "./timeline.ts";
import {
  dedupeRoomBroadcasts,
  isRoomBriefText,
  mergeRoomHistories,
  relayFromAgentEvent,
  roomTimelineOf,
  stripRoomBrief,
} from "./timeline.ts";

// §7.5's merge and dedup: the user's one broadcast lands in every receiving bot's session and
// shows once with 发给 A、B; the four cases here pin the rule; relays come from the sender's
// agent events (tool start, name === "sessions_send").

const row = (over: Partial<ChatMessageRow>): ChatMessageRow => ({
  role: "user",
  content: "同一句话",
  timestamp: 1000,
  messageId: "m1",
  ...over,
});

const source = (botId: string, rows: ChatMessageRow[]): RoomSource => ({
  botId,
  sessionKey: `agent:${botId}:room`,
  rows,
});

const brief = (text: string, to = "main") =>
  `【房间：发布小组】成员：main、writer。这句话由用户在房间里发出，发给：${to}。\n其他成员在这个房间里的对话：writer=agent:writer:room-r1\n\n${text}`;

describe("room brief strip", () => {
  it("keeps the user's own words and drops both routing lines (live shape 2026-12-20)", () => {
    const text = brief("把 12.17 的发布说明整理一下");
    expect(isRoomBriefText(text)).toBe(true);
    expect(stripRoomBrief(text)).toBe("把 12.17 的发布说明整理一下");
    // The header differs per recipient — after the strip both copies are identical text.
    expect(stripRoomBrief(brief("把 12.17 的发布说明整理一下", "writer"))).toBe(
      "把 12.17 的发布说明整理一下",
    );
    // The en markers strip the same way.
    const en =
      "[Room: release] Members: main, writer. This message was sent by the user in the room, to: main.\nOther members' conversations in this room: writer=agent:writer:room-r1\n\ngo";
    expect(isRoomBriefText(en)).toBe(true);
    expect(stripRoomBrief(en)).toBe("go");
    expect(isRoomBriefText("普通消息")).toBe(false);
    expect(stripRoomBrief("普通消息")).toBe("普通消息");
  });
});

describe("dedupeRoomBroadcasts (§7.5 four cases)", () => {
  const entry = (
    botId: string,
    over: { role?: "user" | "assistant"; text?: string; at?: number } = {},
  ) => ({
    kind: "message" as const,
    role: (over.role ?? "user") as "user" | "assistant",
    text: over.text ?? "同一句话",
    at: over.at ?? 1000,
    messageId: null,
    failed: false,
    botId,
    sentTo: [],
  });

  it("1. same user text, different bots, within 2s → one entry carrying both bot ids", () => {
    const merged = dedupeRoomBroadcasts([entry("main"), entry("writer", { at: 2500 })]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.sentTo).toEqual(["main", "writer"]);
  });

  it("2. same text but more than 2s apart → both stay", () => {
    const merged = dedupeRoomBroadcasts([entry("main"), entry("writer", { at: 4500 })]);
    expect(merged).toHaveLength(2);
    expect(merged.every((item) => item.sentTo.length === 1)).toBe(true);
  });

  it("3. same timing and text but one is the bot's own message → no dedup across roles", () => {
    const merged = dedupeRoomBroadcasts([entry("main"), entry("writer", { role: "assistant" })]);
    expect(merged).toHaveLength(2);
  });

  it("4. same timing and role but different text → no dedup; three bots collapse into one", () => {
    expect(dedupeRoomBroadcasts([entry("main"), entry("writer", { text: "别的" })])).toHaveLength(
      2,
    );
    const three = dedupeRoomBroadcasts([
      entry("main"),
      entry("writer", { at: 1500 }),
      entry("writer", { at: 3000 }),
    ]);
    expect(three).toHaveLength(1);
    // The third copy is writer again — already named, no duplicate entry in sentTo.
    expect(three[0]?.sentTo).toEqual(["main", "writer"]);
  });

  it("5. a bot's reply between two copies does not break the dedup (scan the whole 2s window)", () => {
    const merged = dedupeRoomBroadcasts([
      entry("main", { at: 1000 }),
      entry("writer", { role: "assistant", text: "main 的回答", at: 1050 }),
      entry("writer", { at: 1100 }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.sentTo).toEqual(["main", "writer"]);
    expect(merged[1]?.role).toBe("assistant");
  });
});

describe("mergeRoomHistories", () => {
  it("merges per-member histories in time order, strips briefs, dedupes broadcasts", () => {
    const merged = mergeRoomHistories([
      source("main", [
        row({ messageId: "a1", timestamp: 2000, content: "main 的回答" }),
        row({ messageId: "u1", timestamp: 1000, content: brief("开始吧") }),
      ]),
      source("writer", [row({ messageId: "u2", timestamp: 1100, content: brief("开始吧") })]),
    ]);
    expect(merged.map((item) => item.text)).toEqual(["开始吧", "main 的回答"]);
    expect(merged[0]?.sentTo).toEqual(["main", "writer"]);
    expect(merged[0]?.botId).toBe("main");
  });
});

describe("relayFromAgentEvent", () => {
  const toolEvent = (over: Partial<AgentEventPayload>): AgentEventPayload => ({
    stream: "tool",
    sessionKey: "agent:main:room",
    ts: 5000,
    data: {
      phase: "start",
      name: "sessions_send",
      // The real tool's args are sessionKey | label | agentId (sessions-send-tool.ts) — the
      // fixtures used to pin a `target` arg the tool does not have.
      args: { sessionKey: "agent:writer:room", message: "帮我润色" },
    },
    ...over,
  });

  it("recognizes a sessions_send tool start as A → B", () => {
    expect(relayFromAgentEvent(toolEvent({}))).toEqual({
      kind: "relay",
      fromBotId: "main",
      toBotId: "writer",
      at: 5000,
    });
  });

  it("recognizes an agentId-relay; a bare label has no bot and produces no row", () => {
    expect(
      relayFromAgentEvent(
        toolEvent({ data: { phase: "start", name: "sessions_send", args: { agentId: "writer" } } }),
      ),
    ).toEqual({ kind: "relay", fromBotId: "main", toBotId: "writer", at: 5000 });
    expect(
      relayFromAgentEvent(
        toolEvent({ data: { phase: "start", name: "sessions_send", args: { label: "writer" } } }),
      ),
    ).toBeNull();
  });

  it("ignores other tools, other phases and unmappable keys", () => {
    expect(relayFromAgentEvent(toolEvent({ data: { phase: "start", name: "read" } }))).toBeNull();
    expect(
      relayFromAgentEvent(toolEvent({ data: { phase: "end", name: "sessions_send" } })),
    ).toBeNull();
    expect(
      relayFromAgentEvent(
        toolEvent({
          data: { phase: "start", name: "sessions_send", args: { sessionKey: "room:x" } },
        }),
      ),
    ).toBeNull();
    expect(relayFromAgentEvent(toolEvent({ stream: "lifecycle" }))).toBeNull();
  });
});

describe("roomTimelineOf", () => {
  it("orders activity blocks, relay rows and messages by time, runs first on ties", () => {
    const message = (botId: string, at: number) => ({
      kind: "message" as const,
      role: "assistant" as const,
      text: "回答",
      at,
      messageId: null,
      failed: false,
      botId,
      sentTo: [],
    });
    const entries = roomTimelineOf({
      messages: [message("main", 2000)],
      runs: [
        {
          runId: "r1",
          sessionKey: "agent:main:room",
          state: "done",
          steps: [],
          children: [],
          startedAt: 1000,
        },
      ],
      finals: { "agent:main:room": { text: "回答" } },
      relays: [{ kind: "relay", fromBotId: "main", toBotId: "writer", at: 1500 }],
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["activity", "relay", "message"]);
  });
});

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
  viewRoomWhileStreaming,
} from "./timeline.ts";
import type { RoomTimelineEntry } from "./timeline.ts";
import type { RunView } from "./types.ts";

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
    sessionKey: `agent:${botId}:room`,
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
  const message = (botId: string, at: number, text = "回答") => ({
    kind: "message" as const,
    role: "assistant" as const,
    text,
    at,
    messageId: null,
    failed: false,
    botId,
    sessionKey: `agent:${botId}:room`,
    sentTo: [],
  });
  const roomRun = (): RunView => ({
    runId: "r1",
    sessionKey: "agent:main:room",
    state: "done",
    steps: [],
    children: [],
    startedAt: 1000,
  });
  const relay = { kind: "relay", fromBotId: "main", toBotId: "writer", at: 1500 } as const;

  it("orders activity blocks, relay rows and messages by time, runs first on ties", () => {
    const entries = roomTimelineOf({
      messages: [message("main", 2000)],
      runs: [roomRun()],
      finals: { r1: { text: "回答" } },
      relays: [relay],
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["activity", "relay", "message"]);
  });

  it("a run's final shows until the member's own persisted reply renders it", () => {
    // Keyed by session, every block showed the room's latest reply beside the message itself.
    const pending = roomTimelineOf({
      messages: [],
      runs: [roomRun()],
      finals: { r1: { text: "回答" } },
      relays: [],
    });
    expect(pending[0]).toMatchObject({ kind: "activity", runId: "r1", final: "回答" });
    const mirrored = roomTimelineOf({
      messages: [message("main", 2000)],
      runs: [roomRun()],
      finals: { r1: { text: "回答" } },
      relays: [],
    });
    expect(mirrored[0]).toMatchObject({ kind: "activity", runId: "r1", final: null });
    // Another member's identical reply is no mirror: its row renders in its own session.
    const otherMember = roomTimelineOf({
      messages: [message("writer", 2000)],
      runs: [roomRun()],
      finals: { r1: { text: "回答" } },
      relays: [],
    });
    expect(otherMember[0]).toMatchObject({ kind: "activity", runId: "r1", final: "回答" });
  });

  // The stream's text is ONE for the whole run (the gateway glues each model call's words to the
  // last), so a final opens with what the bot said before a tool call. The room shows those words
  // as the member's own rows; the block used to say them again with the reply (2026-12-27).
  it("a run that said something before a tool call: its words show once, wherever they land", () => {
    const final = "我先问问 writer。\n\n好的，发布了。";
    // Only the remark's row has landed: the block says the whole run, the remark first.
    const midway = roomTimelineOf({
      messages: [message("main", 1500, "我先问问 writer。")],
      runs: [roomRun()],
      finals: { r1: { text: final } },
      relays: [],
    });
    expect(midway.map((entry) => entry.kind)).toEqual(["activity"]);
    expect(midway[0]).toMatchObject({ kind: "activity", runId: "r1", final });
    // The remark's row and a save of the reply: the remark is the member's own row, the block
    // stands for the save.
    const saving = roomTimelineOf({
      messages: [message("main", 1500, "我先问问 writer。"), message("main", 2000, "好的，发布")],
      runs: [roomRun()],
      finals: { r1: { text: final } },
      relays: [],
    });
    expect(saving.map((entry) => entry.kind)).toEqual(["activity", "message"]);
    expect(saving[1]).toMatchObject({ text: "我先问问 writer。" });
    expect(saving[0]).toMatchObject({ final: "好的，发布了。" });
    // The reply's own row landed too: the rows say it all.
    const done = roomTimelineOf({
      messages: [
        message("main", 1500, "我先问问 writer。"),
        message("main", 2000, "好的，发布了。"),
      ],
      runs: [roomRun()],
      finals: { r1: { text: final } },
      relays: [],
    });
    expect(done.map((entry) => entry.kind)).toEqual(["activity", "message", "message"]);
    expect(done[0]).toMatchObject({ final: null });
  });

  it("the member's next run ends the window: a later reply with the same words is no mirror", () => {
    const second: RunView = {
      runId: "r2",
      sessionKey: "agent:main:room",
      state: "done",
      steps: [],
      children: [],
      startedAt: 3000,
    };
    // r1's own reply never persisted; r2's did, with the same words.
    const entries = roomTimelineOf({
      messages: [message("main", 3500, "好的")],
      runs: [roomRun(), second],
      finals: { r1: { text: "好的" }, r2: { text: "好的" } },
      relays: [],
    });
    expect(entries[0]).toMatchObject({ runId: "r1", final: "好的" });
    expect(entries[1]).toMatchObject({ runId: "r2", final: null });
  });
});

// ── A member's reply on its way (2026-12-27) ──

describe("viewRoomWhileStreaming", () => {
  const user = (botId: string, at: number, text = "开始吧") => ({
    kind: "message" as const,
    role: "user" as const,
    text,
    at,
    messageId: null,
    failed: false,
    botId,
    sessionKey: `agent:${botId}:room`,
    sentTo: [],
  });
  const run = (runId: string, botId: string, startedAt: number): RunView => ({
    runId,
    sessionKey: `agent:${botId}:room`,
    state: "running",
    steps: [],
    children: [],
    startedAt,
  });
  const block = (runId: string, botId: string, startedAt: number): RoomTimelineEntry => ({
    kind: "activity",
    runId,
    run: run(runId, botId, startedAt),
    final: null,
  });
  const texts = (entries: RoomTimelineEntry[]) =>
    entries.map((entry) => (entry.kind === "message" ? `${entry.role}:${entry.text}` : entry.kind));
  const stream = (botId: string, text: string) => ({
    sessionKey: `agent:${botId}:room`,
    text,
  });

  it("the live bubble stands for the run's saved rows: they are out, and its text is the stream's", () => {
    const entries: RoomTimelineEntry[] = [
      user("main", 1000),
      block("r1", "main", 1000),
      { ...user("main", 2100, "发布说明在"), role: "assistant" },
    ];
    const view = viewRoomWhileStreaming(entries, {
      r1: stream("main", "发布说明在整理，"),
    });
    expect(texts(view.entries)).toEqual(["user:开始吧", "activity"]);
    expect(view.live).toEqual({ r1: "发布说明在整理，" });
  });

  it("a save that lands ahead of the stream is the better copy: the bubble shows it", () => {
    const entries: RoomTimelineEntry[] = [
      block("r1", "main", 1000),
      { ...user("main", 2100, "发布说明在整理，马上好。"), role: "assistant" },
    ];
    const view = viewRoomWhileStreaming(entries, { r1: stream("main", "发布说明在整") });
    expect(texts(view.entries)).toEqual(["activity"]);
    expect(view.live).toEqual({ r1: "发布说明在整理，马上好。" });
  });

  it("a row that reads as another message stays, and the bubble does not repeat it", () => {
    const entries: RoomTimelineEntry[] = [
      block("r1", "main", 1000),
      { ...user("main", 2100, "上一轮留下的话"), role: "assistant" },
    ];
    const view = viewRoomWhileStreaming(entries, { r1: stream("main", "发布说明在整理") });
    expect(texts(view.entries)).toEqual(["activity", "assistant:上一轮留下的话"]);
    expect(view.live).toEqual({ r1: "发布说明在整理" });
  });

  // The stream's text is ONE for the whole run: it opens with what the bot said before a tool
  // call, whose own row is on the page too. The bubble says all the run's words so far; the rows
  // step aside with the saves, and come back when the final lands (roomTimelineOf sorts them).
  it("words said before a tool call: the bubble says all the run's words; their rows step aside too", () => {
    const entries: RoomTimelineEntry[] = [
      block("r1", "main", 1000),
      { ...user("main", 1500, "我先问问 writer。"), role: "assistant" },
      { ...user("main", 2100, "好的"), role: "assistant" },
    ];
    const view = viewRoomWhileStreaming(entries, {
      r1: stream("main", "我先问问 writer。\n\n好的，发布"),
    });
    expect(texts(view.entries)).toEqual(["activity"]);
    expect(view.live).toEqual({ r1: "我先问问 writer。\n\n好的，发布" });
  });

  it("a save ahead of the stream, under a remark: the bubble shows the rows' words, remark first", () => {
    const entries: RoomTimelineEntry[] = [
      block("r1", "main", 1000),
      { ...user("main", 1500, "我先问问 writer。"), role: "assistant" },
      { ...user("main", 2100, "好的，发布了。"), role: "assistant" },
    ];
    const view = viewRoomWhileStreaming(entries, {
      r1: stream("main", "我先问问 writer。\n\n好的"),
    });
    expect(texts(view.entries)).toEqual(["activity"]);
    expect(view.live).toEqual({ r1: "我先问问 writer。\n\n好的，发布了。" });
  });

  it("another member's rows, blocks and relays in between are not the run's", () => {
    const entries: RoomTimelineEntry[] = [
      block("r1", "main", 1000),
      { kind: "relay", fromBotId: "main", toBotId: "writer", at: 1200 },
      block("r2", "writer", 1300),
      { ...user("writer", 2000, "writer 的话"), role: "assistant" },
      { ...user("main", 2100, "发布说明在"), role: "assistant" },
    ];
    const view = viewRoomWhileStreaming(entries, { r1: stream("main", "发布说明在整理") });
    expect(texts(view.entries)).toEqual(["activity", "relay", "activity", "assistant:writer 的话"]);
    expect(view.live).toEqual({ r1: "发布说明在整理" });
  });

  it("the member's next run ends the window", () => {
    const entries: RoomTimelineEntry[] = [
      block("r1", "main", 1000),
      block("r3", "main", 2000),
      { ...user("main", 2100, "发布说明在"), role: "assistant" },
    ];
    const view = viewRoomWhileStreaming(entries, { r1: stream("main", "发布说明在整理") });
    expect(texts(view.entries)).toEqual(["activity", "activity", "assistant:发布说明在"]);
    expect(view.live).toEqual({ r1: "发布说明在整理" });
  });

  it("several members stream at once: each bubble stands for its own run's rows", () => {
    const entries: RoomTimelineEntry[] = [
      block("r1", "main", 1000),
      block("r2", "writer", 1100),
      { ...user("writer", 2000, "writer 写的"), role: "assistant" },
      { ...user("main", 2100, "main 写的"), role: "assistant" },
    ];
    const view = viewRoomWhileStreaming(entries, {
      r1: stream("main", "main 写的，"),
      r2: stream("writer", "writer 写的，"),
    });
    expect(texts(view.entries)).toEqual(["activity", "activity"]);
    expect(view.live).toEqual({ r1: "main 写的，", r2: "writer 写的，" });
  });

  it("a run whose block is not on the page yet waits at the end; nothing else moves", () => {
    const entries: RoomTimelineEntry[] = [user("main", 1000)];
    const view = viewRoomWhileStreaming(entries, {
      "run-new": stream("writer", "来了，"),
      r1: stream("main", "   "),
    });
    expect(view.entries).toBe(entries);
    expect(view.live).toEqual({});
    expect(view.waiting).toEqual(["run-new"]);
  });

  it("no stream: the entries are the same list", () => {
    const entries: RoomTimelineEntry[] = [user("main", 1000)];
    expect(viewRoomWhileStreaming(entries, {}).entries).toBe(entries);
  });
});

describe("mergeRoomHistories hides gateway-written turns and tool results", () => {
  it("a subagent brief, the silence token or a tool's result in a member's session never reaches the room", () => {
    const merged = mergeRoomHistories([
      source("main", [
        row({ messageId: "u1", timestamp: 100, content: "大家好" }),
        row({
          messageId: "ctx",
          timestamp: 200,
          content: "[Mon 2026-12-21 13:30 GMT+8] [Subagent Context] You are running as a subagent.",
        }),
        row({
          role: "assistant",
          messageId: "a0",
          timestamp: 300,
          content: "NO_REPLY",
        }),
        row({ role: "assistant", messageId: "a1", timestamp: 400, content: "收到" }),
        // A tool's result row is the raw JSON of what the tool returned, not bot speech
        // (seen live 2026-12-21: `{"requester":"main",…}` rendered as something main said).
        row({
          role: "toolResult",
          messageId: "t1",
          timestamp: 450,
          content: [{ type: "text", text: '{"status":"accepted"}' }],
        }),
      ]),
    ]);
    expect(merged.map((entry) => [entry.role, entry.text])).toEqual([
      ["user", "大家好"],
      ["assistant", "收到"],
    ]);
    expect(merged[0]?.sessionKey).toBe("agent:main:room");
  });

  it("the follow-up after an async command and a handoff's origin note stay out of the room too", () => {
    const merged = mergeRoomHistories([
      source("main", [
        row({ messageId: "u1", timestamp: 100, content: brief("开始") }),
        row({
          messageId: "ctx",
          timestamp: 200,
          content:
            "[Mon 2026-12-21 13:30 GMT+8] An async command the user already approved has completed.\n\nExact completion details:\nexit 0",
        }),
        row({ role: "assistant", messageId: "a1", timestamp: 300, content: "跑完了" }),
        row({
          role: "assistant",
          messageId: "a2",
          timestamp: 400,
          content: "[handoff]\n\n已转交给「writer」：跑完了",
        }),
      ]),
    ]);
    expect(merged.map((entry) => [entry.role, entry.text])).toEqual([
      ["user", "开始"],
      ["assistant", "跑完了"],
    ]);
  });
});

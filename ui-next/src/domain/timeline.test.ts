import { describe, expect, it } from "vitest";
import type { ChatMessageRow } from "../rpc/chat.ts";
import {
  buildTimeline,
  collapseAssistantRows,
  isInjectedFailureRow,
  mergeMessageRow,
  textOfContent,
} from "./timeline.ts";
import type { RunView } from "./types.ts";

// Spec 5.6: `session.message` dedupes by messageId and replaces in place; the timeline merges
// rows and runs in time order with the activity block before its assistant row.

const row = (over: Partial<ChatMessageRow> = {}): ChatMessageRow => ({
  role: "user",
  content: "你好",
  timestamp: 100,
  ...over,
});

const run = (runId: string, startedAt: number): RunView => ({
  runId,
  sessionKey: "agent:main:main",
  startedAt,
  state: "done",
  steps: [],
  children: [],
});

describe("mergeMessageRow", () => {
  it("merges by messageId and replaces in place; rows without an id merge by role+time", () => {
    let rows = [row({ messageId: "m1" })];
    rows = mergeMessageRow(rows, row({ messageId: "m1", content: "改过的" }));
    expect(rows).toHaveLength(1);
    expect(textOfContent(rows[0]?.content)).toBe("改过的");
    rows = mergeMessageRow(rows, row({ messageId: "m2", timestamp: 200 }));
    expect(rows).toHaveLength(2);
    // No ids at all: same role and timestamp is the same row.
    let plain = [row()];
    plain = mergeMessageRow(plain, row({ content: "替换" }));
    expect(plain).toHaveLength(1);
    expect(textOfContent(plain[0]?.content)).toBe("替换");
  });
});

describe("buildTimeline", () => {
  it("orders rows and runs in time order; each run's block precedes its assistant row", () => {
    const entries = buildTimeline({
      rows: [
        row({ timestamp: 100, messageId: "u1" }),
        row({
          role: "assistant",
          content: "回答",
          timestamp: 400,
          messageId: "a1",
          provider: "zai",
        }),
      ],
      runs: [run("r1", 200)],
      finals: {
        "agent:main:main": {
          sessionKey: "agent:main:main",
          runId: "r1",
          text: "回答",
          at: 400,
          failed: false,
        },
      },
    });
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity", "message"]);
    const block = entries[1];
    if (block?.kind !== "activity") {
      throw new Error("expected an activity block");
    }
    expect(block.runId).toBe("r1");
    expect(block.final).toBe("回答");
  });

  it("a run without rows still lands as a block; the injected failure marks the row", () => {
    const entries = buildTimeline({
      rows: [],
      runs: [run("r2", 50)],
      finals: {},
    });
    expect(entries).toHaveLength(1);
    expect(
      isInjectedFailureRow(
        row({
          role: "assistant",
          provider: "kaijibot",
          content: [{ type: "text", text: "⚠️ Agent failed before reply: x" }],
        }),
      ),
    ).toBe(true);
    expect(isInjectedFailureRow(row({ role: "assistant", provider: "zai" }))).toBe(false);
  });
});

describe("textOfContent", () => {
  it("joins text blocks and passes strings through", () => {
    expect(textOfContent("plain")).toBe("plain");
    expect(
      textOfContent([
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ]),
    ).toBe("ab");
    expect(textOfContent([{ type: "image" }])).toBe("");
    expect(textOfContent(null)).toBe("");
  });
});

describe("collapseAssistantRows", () => {
  it("drops empty assistant placeholders and older streaming snapshots (live capture 2026-12-20)", () => {
    const rows: ChatMessageRow[] = [
      row({ role: "assistant", content: [{ type: "text", text: "" }], timestamp: 10 }),
      row({ role: "assistant", content: [{ type: "text", text: "灯" }], timestamp: 20 }),
      row({ role: "assistant", content: [{ type: "text", text: "灯是夜里" }], timestamp: 30 }),
      row({
        role: "assistant",
        content: [{ type: "text", text: "灯是夜里的太阳" }],
        timestamp: 40,
      }),
      row({
        role: "assistant",
        content: [{ type: "text", text: "另一件事，与此无关" }],
        timestamp: 50,
      }),
      row({ role: "user", content: [{ type: "text", text: "写一篇 2500 字" }], timestamp: 60 }),
    ];
    const kept = collapseAssistantRows(rows);
    expect(kept.map((entry) => textOfContent(entry.content))).toEqual([
      "灯是夜里的太阳",
      "另一件事，与此无关",
      "写一篇 2500 字",
    ]);
  });

  it("identical failure notices from separate runs collapse to the newest", () => {
    const failure = "⚠️ Agent failed before reply: No API key";
    const rows: ChatMessageRow[] = [
      row({
        role: "assistant",
        provider: "kaijibot",
        content: [{ type: "text", text: failure }],
        timestamp: 1,
      }),
      row({
        role: "assistant",
        provider: "kaijibot",
        content: [{ type: "text", text: failure }],
        timestamp: 2,
      }),
    ];
    expect(collapseAssistantRows(rows)).toHaveLength(1);
  });

  it("buildTimeline uses the collapsed rows", () => {
    const entries = buildTimeline({
      rows: [
        row({ role: "assistant", content: [{ type: "text", text: "" }], timestamp: 10 }),
        row({ role: "assistant", content: [{ type: "text", text: "ab" }], timestamp: 20 }),
        row({ role: "assistant", content: [{ type: "text", text: "abc" }], timestamp: 30 }),
      ],
      runs: [],
      finals: {},
    });
    expect(entries.filter((entry) => entry.kind === "message")).toHaveLength(1);
  });
});

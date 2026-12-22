import { describe, expect, it } from "vitest";
import { listableSessions, roomSessionKeysOf, sessionTitleOf } from "./session-list.ts";
import type { SessionRow } from "./types.ts";

// Operator 2026-12-22: a bot's rail lists the sessions under it. The rows and key shapes are the
// ones the isolated gateway returned live (sessions.list / sessions.create).

const row = (key: string, over: Partial<SessionRow> = {}): SessionRow => ({
  key,
  kind: "direct",
  updatedAt: 1,
  ...over,
});

describe("listableSessions", () => {
  it("lists the bot's own conversation first, then its sessions freshest first", () => {
    const list = listableSessions({
      rows: {
        "agent:writer:dashboard:old": row("agent:writer:dashboard:old", { updatedAt: 10 }),
        "agent:writer:main": row("agent:writer:main", { updatedAt: 5 }),
        "agent:writer:dashboard:new": row("agent:writer:dashboard:new", {
          updatedAt: 20,
          label: "picker check",
        }),
        // Another bot's sessions are not this bot's.
        "agent:main:dashboard:x": row("agent:main:dashboard:x", { updatedAt: 30 }),
        // System keys stay out.
        "agent:writer:main:heartbeat": row("agent:writer:main:heartbeat", { updatedAt: 40 }),
        "agent:writer:subagent:abc": row("agent:writer:subagent:abc", { updatedAt: 40 }),
      },
      botId: "writer",
      roomSessionKeys: new Set(),
      mainTitle: "Main conversation",
      untitledTitle: "Untitled",
    });
    expect(list.map((entry) => entry.key)).toEqual([
      "agent:writer:main",
      "agent:writer:dashboard:new",
      "agent:writer:dashboard:old",
    ]);
    expect(list[0]?.title).toBe("Main conversation");
    expect(list[1]?.title).toBe("picker check");
    expect(list[2]?.title).toBe("Untitled");
  });

  it("a bot never talked to still lists its own conversation", () => {
    const list = listableSessions({
      rows: {},
      botId: "fresh",
      roomSessionKeys: new Set(),
      mainTitle: "Main conversation",
      untitledTitle: "Untitled",
    });
    expect(list).toEqual([
      {
        key: "agent:fresh:main",
        title: "Main conversation",
        main: true,
        updatedAt: 0,
        running: false,
      },
    ]);
  });

  it("room members and spawned children are not the user's to pick", () => {
    // A room member's key has the same dashboard shape as a session the user opened.
    const rooms = [
      { sessionKeys: { writer: "agent:writer:dashboard:room", main: "agent:main:dashboard:room" } },
    ];
    const list = listableSessions({
      rows: {
        "agent:writer:dashboard:room": row("agent:writer:dashboard:room", { updatedAt: 90 }),
        "agent:writer:dashboard:child": row("agent:writer:dashboard:child", {
          updatedAt: 80,
          parentSessionKey: "agent:writer:main",
          spawnedBy: "writer",
        }),
        "agent:writer:dashboard:mine": row("agent:writer:dashboard:mine", { updatedAt: 70 }),
      },
      botId: "writer",
      roomSessionKeys: roomSessionKeysOf(rooms),
      mainTitle: "Main",
      untitledTitle: "Untitled",
    });
    expect(list.map((entry) => entry.key)).toEqual([
      "agent:writer:main",
      "agent:writer:dashboard:mine",
    ]);
  });

  it("a running session says so", () => {
    const list = listableSessions({
      rows: {
        "agent:writer:dashboard:busy": row("agent:writer:dashboard:busy", { status: "running" }),
      },
      botId: "writer",
      roomSessionKeys: new Set(),
      mainTitle: "Main",
      untitledTitle: "Untitled",
    });
    expect(list.find((entry) => entry.key === "agent:writer:dashboard:busy")?.running).toBe(true);
    expect(list.find((entry) => entry.main)?.running).toBe(false);
  });

  it("the bot's own conversation keeps its fixed title, whatever was said last", () => {
    // Seen live 2026-12-22: the main row's preview was the bot's last line, markdown and all.
    const list = listableSessions({
      rows: {
        "agent:writer:main": row("agent:writer:main", {
          lastMessagePreview: "**结论：9.9 更大。**",
        }),
      },
      botId: "writer",
      roomSessionKeys: new Set(),
      mainTitle: "Main conversation",
      untitledTitle: "Untitled",
    });
    expect(list[0]?.title).toBe("Main conversation");
  });
});

describe("sessionTitleOf", () => {
  it("prefers the name the user gave, then the derived title, then the first line of the preview", () => {
    expect(sessionTitleOf({ label: "  picker check  " }, "fallback")).toBe("picker check");
    expect(sessionTitleOf({ label: "  ", derivedTitle: "  Reset behaviour " }, "x")).toBe(
      "Reset behaviour",
    );
    expect(
      sessionTitleOf({ lastMessagePreview: "\n\n  帮我看一下 /reset 的行为\n第二行" }, "x"),
    ).toBe("帮我看一下 /reset 的行为");
    expect(sessionTitleOf({ lastMessagePreview: "   \n " }, "fallback")).toBe("fallback");
    // Markdown comes off a preview: it is a message, not a title.
    expect(sessionTitleOf({ lastMessagePreview: "**结论：9.9 更大。**" }, "x")).toBe(
      "结论：9.9 更大。",
    );
    expect(sessionTitleOf({ lastMessagePreview: "## 改动说明\n正文" }, "x")).toBe("改动说明");
    // The gateway's wrapper comes off a preview it wrote for a wrapped message (live
    // 2026-12-22: a board card was titled 「Sender (untrusted metadata):」).
    expect(
      sessionTitleOf(
        {
          lastMessagePreview:
            'Sender (untrusted metadata):\n```json\n{\n  "label": "operator",\n  "id": "operator"\n}\n```\n\n[Tue 2026-12-22 23:30 GMT+8] 用 exec 工具运行 echo board-check',
        },
        "x",
      ),
    ).toBe("用 exec 工具运行 echo board-check");
    // A preview that is only the wrapper names nothing.
    expect(sessionTitleOf({ lastMessagePreview: "Sender (untrusted metadata):" }, "fallback")).toBe(
      "fallback",
    );
    // A long first line is cut to a title's length.
    expect(sessionTitleOf({ lastMessagePreview: "x".repeat(80) }, "x")).toBe(`${"x".repeat(60)}…`);
  });
});

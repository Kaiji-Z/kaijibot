import { describe, expect, it } from "vitest";
import {
  groupSessions,
  listableSessions,
  roomSessionKeysOf,
  searchSessions,
  sessionMainKey,
  sessionTitleOf,
} from "./session-list.ts";
import type { SessionRow } from "./types.ts";

// Operator 2026-12-22: a bot's rail lists the sessions under it. The rows and key shapes are the
// ones the isolated gateway returned live (sessions.list / sessions.create).

const row = (key: string, over: Partial<SessionRow> = {}): SessionRow => ({
  key,
  kind: "direct",
  updatedAt: 1,
  ...over,
});

// The clock the list is read at; the fixtures' times are milliseconds after the epoch.
const NOW = 1;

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
      now: NOW,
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
      now: NOW,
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
      now: NOW,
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
      now: NOW,
    });
    expect(list.find((entry) => entry.key === "agent:writer:dashboard:busy")?.running).toBe(true);
    expect(list.find((entry) => entry.main)?.running).toBe(false);
  });

  // 2027-01-02: a cron job's row said `running` for three days across two gateway restarts; no
  // run lasts two hours by the gateway's own rules, so a `running` row older than that is a
  // leftover (domain/bot-status.ts) and the list does not say 在处理 for it.
  it("a running row older than any run can last does not say so", () => {
    const STALE = 2 * 60 * 60_000;
    const startedAt = 10 * STALE;
    const listAt = (now: number) =>
      listableSessions({
        rows: {
          "agent:writer:dashboard:busy": row("agent:writer:dashboard:busy", {
            status: "running",
            startedAt,
          }),
        },
        botId: "writer",
        roomSessionKeys: new Set(),
        mainTitle: "Main",
        untitledTitle: "Untitled",
        now,
      });

    expect(listAt(startedAt + STALE).find((entry) => !entry.main)?.running).toBe(true);
    expect(listAt(startedAt + STALE + 1).find((entry) => !entry.main)?.running).toBe(false);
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
      now: NOW,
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

// 置顶、搜索与按天分组 (chat-parity C4, 2026-12-28): the rail's list keeps a pinned
// conversation on top, finds one by its name or by what was said last, and shows the rest
// under 今天 / 昨天 / 更早.
describe("pinned, search and day groups", () => {
  const now = new Date(2026, 11, 28, 15, 0, 0).getTime();
  const hour = 3_600_000;
  const rows: Record<string, SessionRow> = {
    "agent:w:main": row("agent:w:main", { updatedAt: now }),
    "agent:w:dashboard:work": row("agent:w:dashboard:work", {
      updatedAt: now - 3 * 24 * hour,
      label: "工作",
      pinned: true,
      lastMessagePreview: "**周报**先列完成项\n再写风险",
    }),
    "agent:w:dashboard:lunch": row("agent:w:dashboard:lunch", {
      updatedAt: now - hour,
      lastMessagePreview: "楼下有家面馆",
    }),
    "agent:w:dashboard:old": row("agent:w:dashboard:old", { updatedAt: now - 26 * hour }),
    "agent:w:dashboard:older": row("agent:w:dashboard:older", { updatedAt: now - 3 * 24 * hour }),
  };
  const list = () =>
    listableSessions({
      rows,
      botId: "w",
      roomSessionKeys: new Set(),
      mainTitle: "Main conversation",
      untitledTitle: "Untitled",
      now: NOW,
    });

  it("a pinned session goes on top, before the bot's own; the rest keep their order", () => {
    const entries = list();
    expect(entries.map((entry) => entry.key)).toEqual([
      "agent:w:dashboard:work",
      "agent:w:main",
      "agent:w:dashboard:lunch",
      "agent:w:dashboard:old",
      "agent:w:dashboard:older",
    ]);
    expect(entries[0]?.pinned).toBe(true);
    expect(entries.slice(1).some((entry) => entry.pinned)).toBe(false);
  });

  it("keeps the last message as plain words, whole, to find the session by", () => {
    const entries = list();
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    expect(byKey.get("agent:w:dashboard:work")?.lastMessage).toBe("周报先列完成项 再写风险");
    expect(byKey.get("agent:w:dashboard:lunch")?.lastMessage).toBe("楼下有家面馆");
    expect(byKey.get("agent:w:main")?.lastMessage).toBeUndefined();
  });

  it("finds a session by its name or by its last message; a blank box lists them all", () => {
    const entries = list();
    expect(searchSessions(entries, "工作").map((entry) => entry.key)).toEqual([
      "agent:w:dashboard:work",
    ]);
    expect(searchSessions(entries, "面馆").map((entry) => entry.key)).toEqual([
      "agent:w:dashboard:lunch",
    ]);
    expect(searchSessions(entries, "  ")).toEqual(entries);
    expect(searchSessions(entries, "不存在的词")).toEqual([]);
  });

  it("matches either way the case falls, and what the box has around the words", () => {
    const withLatin: Record<string, SessionRow> = {
      "agent:w:main": row("agent:w:main", { updatedAt: now }),
      "agent:w:dashboard:ci": row("agent:w:dashboard:ci", {
        updatedAt: now,
        label: "CI",
        lastMessagePreview: "the Pipeline failed",
      }),
    };
    const entries = listableSessions({
      rows: withLatin,
      botId: "w",
      roomSessionKeys: new Set(),
      mainTitle: "Main conversation",
      untitledTitle: "Untitled",
      now: NOW,
    });
    expect(searchSessions(entries, " ci ").map((entry) => entry.key)).toEqual([
      "agent:w:dashboard:ci",
    ]);
    expect(searchSessions(entries, "PIPELINE").map((entry) => entry.key)).toEqual([
      "agent:w:dashboard:ci",
    ]);
  });

  it("groups by day — pinned on top, then today, yesterday and earlier, none empty shown", () => {
    const groups = groupSessions(list(), now);
    expect(groups.map((group) => [group.bucket, group.entries.map((entry) => entry.key)])).toEqual([
      ["pinned", ["agent:w:dashboard:work"]],
      ["today", ["agent:w:main", "agent:w:dashboard:lunch"]],
      ["yesterday", ["agent:w:dashboard:old"]],
      ["earlier", ["agent:w:dashboard:older"]],
    ]);
  });

  it("a bot never talked to is a conversation of today", () => {
    const entries = listableSessions({
      rows: {},
      botId: "fresh",
      roomSessionKeys: new Set(),
      mainTitle: "Main conversation",
      untitledTitle: "Untitled",
      now: NOW,
    });
    expect(groupSessions(entries, now).map((group) => group.bucket)).toEqual(["today"]);
  });
});

// U3 (.goal/SPEC-needs-you-activity.md §3): for a named Control UI user the bot's own
// conversation is the user's own — `agent:<bot>:ui:<id>` — and it stands first in the list.
describe("a named user's own conversation", () => {
  it("sessionMainKey follows the current user", () => {
    expect(sessionMainKey("main")).toBe("agent:main:main");
    expect(sessionMainKey("main", { id: "operator", name: "Operator", legacy: true })).toBe(
      "agent:main:main",
    );
    expect(sessionMainKey("main", { id: "kaiji", name: "Kaiji" })).toBe("agent:main:ui:kaiji");
  });

  it("the list puts the user's own conversation first and lists the dashboard sessions beside it", () => {
    const list = listableSessions({
      rows: {
        "agent:writer:ui:kaiji": row("agent:writer:ui:kaiji", { updatedAt: 5 }),
        "agent:writer:dashboard:new": row("agent:writer:dashboard:new", { updatedAt: 20 }),
        "agent:writer:dashboard:old": row("agent:writer:dashboard:old", { updatedAt: 10 }),
        // The legacy operator's own conversation is not this user's to pick.
        "agent:writer:main": row("agent:writer:main", { updatedAt: 99 }),
      },
      botId: "writer",
      roomSessionKeys: new Set(),
      mainTitle: "Main conversation",
      untitledTitle: "Untitled",
      now: NOW,
      user: { id: "kaiji", name: "Kaiji" },
    });
    expect(list.map((entry) => entry.key)).toEqual([
      "agent:writer:ui:kaiji",
      "agent:writer:dashboard:new",
      "agent:writer:dashboard:old",
    ]);
    expect(list[0]?.main).toBe(true);
    expect(list.slice(1).every((entry) => !entry.main)).toBe(true);
  });
});

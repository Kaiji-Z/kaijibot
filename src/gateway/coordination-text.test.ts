import { describe, expect, it } from "vitest";
import {
  formatHandoffBrief,
  formatHandoffOriginNote,
  formatRoomBrief,
  isHandoffBrief,
  isHandoffOriginNote,
  roomSessionLabel,
} from "./coordination-text.js";

// Spec §8.5: the fixed first-line markers are the contract the UI recognizes, so both
// locales are asserted literally.

describe("coordination text", () => {
  it("formats the room brief (zh-CN) with members, targets, side conversations and the body", () => {
    const brief = formatRoomBrief({
      roomName: "项目",
      members: [
        { agentId: "main", name: "总管" },
        { agentId: "writer", name: "写手" },
      ],
      targets: [{ agentId: "writer", name: "写手" }],
      others: [{ name: "总管", sessionKey: "agent:main:room-1" }],
      message: "开始吧",
    });
    const [first, second, blank, body] = brief.split("\n");
    expect(first).toBe("【房间：项目】成员：总管、写手。这句话由用户在房间里发出，发给：写手。");
    expect(second).toBe("其他成员在这个房间里的对话：总管=agent:main:room-1");
    expect(blank).toBe("");
    expect(body).toBe("开始吧");
  });

  it("formats the room brief (en) with the [Room] marker", () => {
    const brief = formatRoomBrief({
      roomName: "proj",
      members: [
        { agentId: "main", name: "main" },
        { agentId: "writer", name: "writer" },
      ],
      targets: [{ agentId: "main", name: "main" }],
      others: [],
      message: "go",
      locale: "en",
    });
    expect(brief.startsWith("[Room: proj] Members: main, writer.")).toBe(true);
    expect(brief).toContain("to: main.");
    expect(brief).toContain("There are no other members' conversations in this room.");
    expect(brief.endsWith("go")).toBe(true);
  });

  it("labels room sessions per locale", () => {
    expect(roomSessionLabel("试用")).toBe("房间：试用");
    expect(roomSessionLabel("trial", "en")).toBe("Room: trial");
  });

  it("formats the handoff brief with quote and coordinator line", () => {
    const plain = formatHandoffBrief({ fromName: "A", message: "帮我看看这个" });
    expect(plain.split("\n")[0]).toBe("【转交】来自 bot「A」的对话（用户在那里把这件事转交给你）");
    expect(plain.endsWith("帮我看看这个")).toBe(true);

    const quoted = formatHandoffBrief({
      fromName: "A",
      quote: "原样引用的一段话",
      message: "处理一下",
    });
    expect(quoted.split("\n")).toEqual([
      "【转交】来自 bot「A」的对话（用户在那里把这件事转交给你）",
      "原话：原样引用的一段话",
      "",
      "处理一下",
    ]);

    const coordinator = formatHandoffBrief({
      fromName: "A",
      message: "分派",
      coordinator: true,
    });
    expect(coordinator.split("\n")[0]).toBe("请由你来分派这件事。");
    expect(coordinator.split("\n")[1]).toContain("【转交】");

    const en = formatHandoffBrief({ fromName: "A", message: "dispatch", locale: "en" });
    expect(en.split("\n")[0]).toBe(
      '[Handoff] Conversation handed over by bot "A" (the user handed this over to you there).',
    );
  });

  it("truncates the origin note preview to 80 characters", () => {
    const long = "字".repeat(120);
    const note = formatHandoffOriginNote({ toName: "writer", message: long });
    expect(note.startsWith("已转交给「writer」：")).toBe(true);
    expect(note.length).toBeLessThan(long.length);
    const preview = note.slice("已转交给「writer」：".length);
    expect(preview).toHaveLength(80);
  });

  it("recognizes both handoff markers and nothing else", () => {
    expect(isHandoffBrief("【转交】来自 bot「A」的对话")).toBe(true);
    expect(isHandoffBrief('[Handoff] Conversation handed over by bot "A"')).toBe(true);
    expect(isHandoffBrief("  [Handoff] indented")).toBe(true);
    expect(isHandoffBrief("普通消息")).toBe(false);
    expect(isHandoffBrief("【房间：x】成员")).toBe(false);
    expect(isHandoffBrief("")).toBe(false);
    // A marker on a later line does not count — the first line decides.
    expect(isHandoffBrief("开头不是标记\n【转交】")).toBe(false);
  });

  it("recognizes the coordinator's brief, whose dispatch line sits above the marker", () => {
    const zh = formatHandoffBrief({ fromName: "writer", message: "分派", coordinator: true });
    const en = formatHandoffBrief({
      fromName: "writer",
      message: "dispatch",
      coordinator: true,
      locale: "en",
    });
    expect(isHandoffBrief(zh)).toBe(true);
    expect(isHandoffBrief(en)).toBe(true);
    // The dispatch line alone, over an ordinary message, is not a handoff.
    expect(isHandoffBrief("请由你来分派这件事。\n普通消息")).toBe(false);
    expect(isHandoffBrief("Please dispatch this task.\nordinary")).toBe(false);
  });

  it("recognizes the handoff origin note label", () => {
    expect(isHandoffOriginNote("handoff")).toBe(true);
    expect(isHandoffOriginNote("other")).toBe(false);
    expect(isHandoffOriginNote(undefined)).toBe(false);
  });
});

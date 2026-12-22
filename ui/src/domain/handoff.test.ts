import { describe, expect, it } from "vitest";
import { handoffBodyText, handoffFromName, isHandoffBriefText } from "./handoff.ts";

// §8.5's recognition contract on the client: the fixed first-line markers decide.

describe("handoff text recognition", () => {
  it("recognizes both markers on the first line", () => {
    expect(
      isHandoffBriefText("【转交】来自 bot「A」的对话（用户在那里把这件事转交给你）\n\n继续做"),
    ).toBe(true);
    expect(isHandoffBriefText('[Handoff] Conversation handed over by bot "A"\n\ngo on')).toBe(true);
    expect(isHandoffBriefText("  [Handoff] indented")).toBe(true);
  });

  it("rejects non-handoff text and later-line markers", () => {
    expect(isHandoffBriefText("普通回复")).toBe(false);
    expect(isHandoffBriefText("【房间：x】成员：A、B。")).toBe(false);
    expect(isHandoffBriefText("第一行不是标记\n【转交】")).toBe(false);
    expect(isHandoffBriefText("")).toBe(false);
  });

  it("recognizes the coordinator's brief, whose dispatch line sits above the marker", () => {
    const zh = "请由你来分派这件事。\n【转交】来自 bot「writer」的对话\n\n把它分派出去";
    const en = 'Please dispatch this task.\n[Handoff] Conversation handed over by bot "writer"';
    expect(isHandoffBriefText(zh)).toBe(true);
    expect(isHandoffBriefText(en)).toBe(true);
    // The dispatch line alone over an ordinary message is not a handoff.
    expect(isHandoffBriefText("请由你来分派这件事。\n普通消息")).toBe(false);
    expect(handoffFromName(zh)).toBe("writer");
    expect(handoffBodyText(zh)).toBe("把它分派出去");
  });

  it("parses the handing bot's name in both locales", () => {
    expect(handoffFromName("【转交】来自 bot「总管」的对话")).toBe("总管");
    expect(handoffFromName('[Handoff] Conversation handed over by bot "writer"')).toBe("writer");
    expect(handoffFromName("【转交】")).toBeNull();
  });

  it("extracts the body after the marker and the quote line", () => {
    const zh = "【转交】来自 bot「A」的对话\n原话：先做这个\n\n真正的任务内容";
    expect(handoffBodyText(zh)).toBe("真正的任务内容");
    const plain = "【转交】来自 bot「A」的对话\n\n没有引用的任务";
    expect(handoffBodyText(plain)).toBe("没有引用的任务");
    const en = '[Handoff] Conversation handed over by bot "A"\nQuoted: do this\n\nthe task';
    expect(handoffBodyText(en)).toBe("the task");
    expect(handoffBodyText("普通文本")).toBe("普通文本");
  });
});

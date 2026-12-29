import { describe, expect, test } from "vitest";
import {
  IMAGE_ATTACHMENT_MARKER,
  collapseAttachmentMarkers,
  collapseDocumentBlocks,
  collapseImageAttachmentMarkers,
} from "./attachment-markers.js";

describe("collapseImageAttachmentMarkers", () => {
  test("leaves a text without the marker as the same string reference", () => {
    const text = "no images here, and none typed as [image attached]";
    expect(collapseImageAttachmentMarkers(text)).toBe(text);
  });

  test("takes the path off every marker", () => {
    expect(
      collapseImageAttachmentMarkers(
        "look\n[image attached: /srv/media/inbound/a.png] and [image attached: /srv/media/inbound/b.jpg]",
      ),
    ).toBe(`look\n${IMAGE_ATTACHMENT_MARKER} and ${IMAGE_ATTACHMENT_MARKER}`);
  });

  test("does not read past a line or a bracket", () => {
    expect(collapseImageAttachmentMarkers("[image attached: /a/b.png] tail]")).toBe(
      `${IMAGE_ATTACHMENT_MARKER} tail]`,
    );
  });
});

// A document a client attached stands in the stored turn as a marker line and its whole text
// (gateway/chat-attachment-document.ts). The model reads the text; a person reads the marker.
describe("collapseDocumentBlocks", () => {
  const block = (name: string, text: string) =>
    [
      `[document attached: ${name}]`,
      `<file name="${name}" mime="text/plain">`,
      '<<<EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>',
      "Source: External",
      "---",
      text,
      '<<<END_EXTERNAL_UNTRUSTED_CONTENT id="0123456789abcdef">>>',
      "</file>",
    ].join("\n");

  test("a document's block comes down to its marker line", () => {
    // A `</file>` written in the document arrives escaped (renderFileContextBlock), so the
    // block ends where the gateway closes it.
    const escaped = "很长的一段\n再一段\n&lt;/file&gt; 文档里自己写的闭标签";
    expect(collapseDocumentBlocks(`帮我看看\n${block("报告.txt", escaped)}`)).toBe(
      "帮我看看\n[document attached: 报告.txt]",
    );
    expect(collapseDocumentBlocks(`${block("a.md", "# a")}\n\n${block("b.md", "# b")}`)).toBe(
      "[document attached: a.md]\n\n[document attached: b.md]",
    );
  });

  test("leaves a text that only mentions the marker as the same string reference", () => {
    const own = "我写了 [document attached: 自己打的字] 这句话";
    expect(collapseDocumentBlocks(own)).toBe(own);
  });

  test("collapseAttachmentMarkers does both", () => {
    expect(
      collapseAttachmentMarkers(`看\n[image attached: /srv/a.png]\n${block("报告.txt", "正文")}`),
    ).toBe("看\n[image attached]\n[document attached: 报告.txt]");
  });
});

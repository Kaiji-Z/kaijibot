import { describe, expect, it } from "vitest";
import type { AgentMessage } from "../../../agent-engine/types.js";
import {
  classifySentimentFromSignals,
  extractImplicitSignals,
} from "../../../cognitive/feedback/collector.js";
import { buildModePromptSection } from "../../../cognitive/mode-router.js";
import { postTurnWords } from "./attempt.post-turn-words.js";

// The turn as the model is given it (lab gateway, 2026-12-29: two documents attached from the
// Control UI) is what `attempt.ts` holds when the turn is over. The readers that come after it —
// persona extraction and fragment collection — ask about what THE USER said.
const DOCUMENT_BLOCK = (name: string, mime: string, text: string): string =>
  [
    `[document attached: ${name}]`,
    `<file name="${name}" mime="${mime}">`,
    "",
    `<<<EXTERNAL_UNTRUSTED_CONTENT id="97407b378903e6fb">>>`,
    "Source: External",
    "---",
    text,
    `<<<END_EXTERNAL_UNTRUSTED_CONTENT id="97407b378903e6fb">>>`,
    "</file>",
  ].join("\n");

const WORDS = "这两份帮我看看";

function storedTurn(body: string, front: string[] = []): string {
  return [...front, body].filter(Boolean).join("\n\n");
}

/** The turn's own messages — the snapshot `attempt.ts` hands over is cut where the turn began. */
function turn(userContent: unknown): AgentMessage[] {
  return [
    { role: "user", content: userContent } as unknown as AgentMessage,
    {
      role: "assistant",
      content: [{ type: "text", text: "我读到了「plan.md」。" }],
    } as unknown as AgentMessage,
  ];
}

const SENDER_BLOCK = [
  "Sender (untrusted metadata):",
  "```json",
  "{",
  '  "label": "KaijiBot Control UI (operator)",',
  '  "id": "operator",',
  '  "name": "KaijiBot Control UI"',
  "}",
  "```",
].join("\n");

describe("post-turn words: what the user said", () => {
  it("names a document in one line, without its text", () => {
    const { userText } = postTurnWords(
      turn(
        storedTurn(
          `[Tue 2026-12-29 09:03 GMT+8] ${WORDS}\n\n${DOCUMENT_BLOCK("plan.md", "text/markdown", "# 周末计划\n\n- 周六上午去公园放风筝")}\n\n${DOCUMENT_BLOCK("notes.txt", "text/plain", "周三：给花浇水")}`,
          [SENDER_BLOCK],
        ),
      ),
    );
    // The marker lines stay where the gateway put them, a blank line apart as the blocks were.
    expect(userText).toBe(
      `${WORDS}\n\n[document attached: plan.md]\n\n[document attached: notes.txt]`,
    );
  });

  it("keeps the user's own words when a document is too long to fit", () => {
    const long = DOCUMENT_BLOCK("report.pdf", "application/pdf", "正文".repeat(3000));
    const { userText } = postTurnWords(turn(storedTurn(`${WORDS}\n\n${long}`)));
    expect(userText.startsWith(WORDS)).toBe(true);
    expect(userText).not.toContain("正文");
    expect(userText).toContain("[document attached: report.pdf]");
  });

  it("takes off the sender block and the stamp, not the words", () => {
    const { userText } = postTurnWords(
      turn(storedTurn(`[Tue 2026-12-29 09:03 GMT+8] ${WORDS}`, [SENDER_BLOCK])),
    );
    expect(userText).toBe(WORDS);
  });

  it("names an image without the gateway's directory", () => {
    const { userText } = postTurnWords(
      turn(
        "[Tue 2026-12-29 09:03 GMT+8] 这是什么\n\n[image attached: /Users/x/.kaijibot/media/inbound/a1b2.png]",
      ),
    );
    expect(userText).toBe("这是什么\n\n[image attached]");
  });

  it("gives the assistant's text as it is", () => {
    const { assistantText } = postTurnWords(turn(storedTurn(WORDS, [SENDER_BLOCK])));
    expect(assistantText).toBe("我读到了「plan.md」。");
  });

  it("takes the turn context off a turn the cognitive layer wrote in front of the words", () => {
    // The order `withContextPrefix` lays out: the sender block, the mode section, then the body.
    const { userText } = postTurnWords(
      turn(
        storedTurn(
          `[Tue 2026-12-29 09:03 GMT+8] ${WORDS}\n\n${DOCUMENT_BLOCK("plan.md", "text/markdown", "# 周末计划")}`,
          [SENDER_BLOCK, buildModePromptSection("hybrid")],
        ),
      ),
    );
    expect(userText).toBe(`${WORDS}\n\n[document attached: plan.md]`);
  });

  it("measures a short reply as short: the sender block once made every reply a long one", () => {
    // The implicit feedback reads a reply's length off this text (100 characters is "engaged",
    // under 20 is "negative"); with the sender block and the stamp in it, 「好」 measured 210.
    const { userText } = postTurnWords(
      turn(storedTurn("[Tue 2026-12-29 09:03 GMT+8] 好", [SENDER_BLOCK])),
    );
    const signals = extractImplicitSignals(userText);
    expect(signals.find((s) => s.type === "response_length")?.value).toBe(1);
    expect(classifySentimentFromSignals(signals)).toBe("negative");
  });
});

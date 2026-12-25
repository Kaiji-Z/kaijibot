import { describe, it, expect } from "vitest";
import { stripEnvelopeFromMessages } from "../chat-sanitize.js";
import { sanitizeChatHistoryMessages } from "./chat.js";

describe("sanitizeChatHistoryMessages", () => {
  it("drops role=system messages from transcript", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "system", content: [{ type: "text", text: "## Skill Evolution\n..." }] },
      { role: "assistant", content: [{ type: "text", text: "hi" }] },
    ];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result.filter((m) => (m as { role?: string }).role === "system")).toHaveLength(0);
    expect(result).toHaveLength(2);
  });

  it("keeps compaction system markers", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      {
        role: "system",
        content: [{ type: "text", text: "Compaction" }],
        __kaijibot: { kind: "compaction" },
      },
    ];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    const systemMsgs = result.filter((m) => (m as { role?: string }).role === "system");
    expect(systemMsgs).toHaveLength(1);
    expect((systemMsgs[0] as { __kaijibot?: { kind?: string } }).__kaijibot?.kind).toBe(
      "compaction",
    );
  });

  it("returns empty array unchanged", () => {
    expect(sanitizeChatHistoryMessages([], 10000)).toEqual([]);
  });

  it("blanks a system-event injection (evolution signal) in place", () => {
    // The row keeps its PLACE in the history with its words gone: it renders nowhere, but it
    // is still where one run ends and the next begins (the Control UI's work timeline reads
    // the boundary off it — removing it merged the two turns on reload).
    const messages = [
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] 刚完成的任务涉及 5 次工具调用\n" +
              "System:\nSystem: 请根据对话上下文自主判断",
          },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "我评估了一下——不值得" }] },
    ];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result).toHaveLength(2);
    expect((result[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe("");
    expect((result[1] as { content: Array<{ text: string }> }).content[0]?.text).toBe(
      "我评估了一下——不值得",
    );
  });

  it("keeps normal user messages that do not start with System: [", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "帮我查一下天气" }] },
      { role: "assistant", content: [{ type: "text", text: "好的" }] },
    ];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result).toHaveLength(2);
  });

  it("blanks a full stored heartbeat turn (events + run prompt + current time)", () => {
    const stored =
      "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] 刚完成的任务涉及 5 次工具调用\n" +
      "System:\nSystem: 请根据对话上下文自主判断\n" +
      "\n" +
      "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。\n" +
      "Current time: 2026/07/03 19:50 (Asia/Shanghai)";
    const messages = [
      { role: "user", content: [{ type: "text", text: stored }] },
      { role: "assistant", content: [{ type: "text", text: "我评估了一下——不值得" }] },
    ];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result).toHaveLength(2);
    expect((result[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe("");
  });

  it("keeps a mixed row's own words when queued events rode in front of them", () => {
    const stored = [
      "System: [2026-07-03 19:50:20 GMT+8] exec finished: pnpm build",
      "",
      "帮我看看这个报错",
    ].join("\n");
    const messages = [{ role: "user", content: [{ type: "text", text: stored }] }];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result).toHaveLength(1);
    const firstBlock = (result[0] as { content?: Array<{ type: string; text?: string }> })
      .content?.[0];
    expect(firstBlock?.text).toBe("帮我看看这个报错");
  });

  it("blanks a periodic-tasks heartbeat turn", () => {
    const stored =
      "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] …\n" +
      "\n" +
      "Run the following periodic tasks (only those due based on their intervals):\n\n" +
      "- 报告: 写周报\n\nAfter completing all due tasks, reply HEARTBEAT_OK.\n" +
      "Current time: 2026/07/03 19:50 (Asia/Shanghai)";
    const messages = [{ role: "user", content: [{ type: "text", text: stored }] }];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result).toHaveLength(1);
    expect((result[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe("");
  });

  it("keeps a user message that merely mentions System: prose", () => {
    const messages = [
      {
        role: "user",
        content: [{ type: "text", text: "日志里全是 System: 开头的行，正常吗" }],
      },
    ];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result).toHaveLength(1);
    expect((result[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe(
      "日志里全是 System: 开头的行，正常吗",
    );
  });

  // The real stored order (session file 2026-11-28): events, sender envelope, per-turn
  // context, then the stamp and the words. The handler strips envelopes BEFORE it
  // sanitizes, and that stripper anchors the envelope at the start the events occupy.
  const SENDER_BLOCK = [
    "Sender (untrusted metadata):",
    "```json",
    '{"label":"operator","id":"operator"}',
    "```",
  ].join("\n");
  const MODE_SECTION = [
    "## Current Mode: Hybrid",
    "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
    "if one naturally emerges from the context.",
  ].join("\n");
  const throughHandler = (messages: unknown[]) =>
    sanitizeChatHistoryMessages(stripEnvelopeFromMessages(messages), 10000);

  it("keeps only the words of a real mixed row (events in front of the envelope)", () => {
    const stored = [
      "System: [2026-07-03 19:50:20 GMT+8] exec finished: pnpm build",
      "System: exit 0",
      "",
      SENDER_BLOCK,
      "",
      MODE_SECTION,
      "",
      "[Thu 2026-12-24 20:22 GMT+8] 帮我看看这个报错",
    ].join("\n");
    const result = throughHandler([{ role: "user", content: [{ type: "text", text: stored }] }]);
    expect(result).toHaveLength(1);
    expect((result[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe(
      "帮我看看这个报错",
    );
  });

  it("blanks a real heartbeat row by its run prompt, not by the appended time line", () => {
    const stored = [
      "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] 刚完成的任务涉及 5 次工具调用",
      "",
      SENDER_BLOCK,
      "",
      MODE_SECTION,
      "",
      "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。",
    ].join("\n");
    const result = throughHandler([{ role: "user", content: [{ type: "text", text: stored }] }]);
    expect(result).toHaveLength(1);
    expect((result[0] as { content: Array<{ text: string }> }).content[0]?.text).toBe("");
  });

  // Two rows the engine really wrote, verbatim off a temporary gateway's transcript on
  // 2026-12-25: a cron reminder turn and the evolution-signal turn of a 3-tool-call turn.
  // The mode section sits ahead of the prompt, the bare `System: ` line keeps its trailing
  // space, and the evolution prompt came out in English.
  const ENGINE_CRON_REMINDER_TURN = [
    "System: [2026-12-25 13:12:29 GMT+8] 这是一条端到端验证用的临时提醒。",
    "",
    "## Current Mode: Hybrid",
    "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
    "if one naturally emerges from the context.",
    "Keep insights concise unless the user engages with them.",
    "",
    "A scheduled reminder has been triggered. The reminder content is:",
    "",
    "这是一条端到端验证用的临时提醒。",
    "",
    "Handle this reminder internally. Do not relay it to the user unless explicitly requested.",
    "Current time: Friday, December 25th, 2026 - 1:12 PM (Asia/Shanghai) / 2026-12-25 05:12 UTC",
  ].join("\n");
  const ENGINE_EVOLUTION_SIGNAL_TURN = [
    "System: [2026-12-25 13:18:18 GMT+8] [Evolution Signal] 刚完成的任务涉及 3 次工具调用（3 种），持续 0 秒。",
    "System: ",
    "System: 请根据对话上下文自主判断：这个任务模式是否值得做成可复用技能？",
    "System: 优先检查已有技能是否能覆盖——如果能，用 patch_skill 改进已有技能。",
    "System: 如果确实需要新技能，调用 evaluate_skill_evolution 工具生成技能草稿，然后让用户审核。",
    "System: 如果觉得不值得，忽略即可。",
    "",
    "## Current Mode: Hybrid",
    "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
    "if one naturally emerges from the context.",
    "Keep insights concise unless the user engages with them.",
    "",
    "A skill evolution signal has been received (shown in system messages above). Evaluate the signal and call evaluate_skill_evolution if the pattern is worth saving as a reusable skill. Handle this internally.",
    "Current time: Friday, December 25th, 2026 - 1:18 PM (Asia/Shanghai) / 2026-12-25 05:18 UTC",
  ].join("\n");

  it("blanks the rows the engine wrote for a cron reminder and for an evolution signal", () => {
    const messages = [ENGINE_CRON_REMINDER_TURN, ENGINE_EVOLUTION_SIGNAL_TURN].map((text) => ({
      role: "user",
      content: [{ type: "text", text }],
    }));
    const result = throughHandler(messages);
    expect(result).toHaveLength(2);
    for (const row of result) {
      expect((row as { content: Array<{ text: string }> }).content[0]?.text).toBe("");
    }
  });

  it("keeps a blanked signal row between the reply before it and the evaluation after it", () => {
    // The reload contract the Control UI's work timeline reads: reply → blanked row →
    // evaluation, each in its own turn.
    const messages = [
      { role: "user", content: [{ type: "text", text: "帮我做一次需要多步工具的检查" }] },
      { role: "assistant", content: [{ type: "text", text: "做完了" }] },
      { role: "user", content: [{ type: "text", text: ENGINE_EVOLUTION_SIGNAL_TURN }] },
      { role: "assistant", content: [{ type: "text", text: "评估：不值得保存" }] },
    ];
    const result = throughHandler(messages);
    expect(result).toHaveLength(4);
    expect((result[1] as { content: Array<{ text: string }> }).content[0]?.text).toBe("做完了");
    expect((result[2] as { content: Array<{ text: string }> }).content[0]?.text).toBe("");
    expect((result[3] as { content: Array<{ text: string }> }).content[0]?.text).toBe(
      "评估：不值得保存",
    );
  });

  it("never drops or rewrites a person's message that carries no event block", () => {
    const texts = [
      "Read HEARTBEAT.md if it exists 这句提示词是什么意思",
      "第一行\nCurrent time: 2026/12/25 11:00 (Asia/Shanghai)",
      "日志如下：\nSystem: service started\nKernel: ok",
    ];
    const messages = texts.map((text) => ({ role: "user", content: [{ type: "text", text }] }));
    const result = throughHandler(messages) as Array<{ content: Array<{ text: string }> }>;
    expect(result.map((row) => row.content[0]?.text)).toEqual(texts);
  });

  // Reply-metadata contract (Control UI ⓘ): the fields the per-reply display reads must
  // survive sanitizeChatHistoryMessages — validation may normalize but never drop them.
  it("keeps model, provider, thinkingLevel and usage on assistant rows", () => {
    const messages = [
      {
        role: "assistant",
        provider: "zai",
        model: "glm-5.4",
        thinkingLevel: "high",
        durationMs: 8200,
        usage: { input: 700, output: 520, cacheRead: 11200, cacheWrite: 0, totalTokens: 12420 },
        content: [{ type: "text", text: "结论：9.9 更大。" }],
      },
    ];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result).toHaveLength(1);
    const row = result[0] as Record<string, unknown>;
    expect(row.model).toBe("glm-5.4");
    expect(row.provider).toBe("zai");
    expect(row.thinkingLevel).toBe("high");
    expect(row.durationMs).toBe(8200);
    expect(row.usage).toMatchObject({ input: 700, output: 520, totalTokens: 12420 });
  });

  it("keeps a delivery mirror row identified so the UI can skip its zeroed usage", () => {
    const messages = [
      {
        role: "assistant",
        provider: "kaijibot",
        model: "delivery-mirror",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
        content: [{ type: "text", text: "已送达" }],
      },
    ];
    const result = sanitizeChatHistoryMessages(messages, 10000);
    expect(result).toHaveLength(1);
    const row = result[0] as Record<string, unknown>;
    expect(row.provider).toBe("kaijibot");
    expect(row.model).toBe("delivery-mirror");
    expect(row.usage).toMatchObject({ totalTokens: 0 });
  });
});

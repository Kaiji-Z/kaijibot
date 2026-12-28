import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createToolSummaryPreviewTranscriptLines } from "./session-preview.test-helpers.js";
import {
  archiveSessionTranscripts,
  countSessionMessages,
  readFirstUserMessageFromTranscript,
  readLastMessagePreviewFromTranscript,
  readLatestSessionUsageFromTranscript,
  readSessionMessages,
  readSessionTitleFieldsFromTranscript,
  readSessionPreviewItemsFromTranscript,
  resolveSessionTranscriptCandidates,
} from "./session-utils.fs.js";

function registerTempSessionStore(
  prefix: string,
  assignPaths: (tmpDir: string, storePath: string) => void,
) {
  let dir = "";
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    assignPaths(dir, path.join(dir, "sessions.json"));
  });
  afterAll(() => {
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

function writeTranscript(tmpDir: string, sessionId: string, lines: unknown[]): string {
  const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
  fs.writeFileSync(transcriptPath, lines.map((line) => JSON.stringify(line)).join("\n"), "utf-8");
  return transcriptPath;
}

function buildBasicSessionTranscript(
  sessionId: string,
  userText = "Hello world",
  assistantText = "Hi there",
): unknown[] {
  return [
    { type: "session", version: 1, id: sessionId },
    { message: { role: "user", content: userText } },
    { message: { role: "assistant", content: assistantText } },
  ];
}

// A user's turn as the transcript stores it for the model (session file 2026-11-28): the sender
// envelope, the per-turn context, then the stamped words. A title, a preview or a preview item
// read off it is what the user said — none of the rest is theirs.
const STORED_USER_TURN = [
  "Sender (untrusted metadata):",
  "```json",
  '{"label":"operator","id":"operator"}',
  "```",
  "",
  "## Current Mode: Hybrid",
  "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
  "if one naturally emerges from the context.",
  "Keep insights concise unless the user engages with them.",
  "",
  "[Thu 2026-12-24 20:22 GMT+8] 你的系统环境适合你工作吗",
].join("\n");
const USER_WORDS = "你的系统环境适合你工作吗";
// A heartbeat/evolution turn: the drained `System:` events in front of the run's prompt
// (drainFormattedSystemEvents + prependEvents), the current-time line appended last.
const HEARTBEAT_TURN = [
  "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] 刚完成的任务涉及 5 次工具调用",
  "System:",
  "System: 请根据对话上下文自主判断",
  "",
  "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。",
  "Current time: 2026/07/03 19:50 (Asia/Shanghai)",
].join("\n");
// Queued events that rode in front of a real user's words.
const MIXED_EVENT_TURN = [
  "System: [2026-07-03 19:50:20 GMT+8] exec finished: pnpm build",
  "",
  "帮我看看这个报错",
].join("\n");
// The same rows in the order the transcript really keeps them: the events stand in front of
// the WHOLE stored turn — envelope, per-turn context, stamp, words. The envelope stripper
// anchors at the start of a text, which the events occupy, so it has to run on what sits
// behind the event block (review 2026-12-25: the titles kept the stamp and the envelope).
const ENVELOPE_LINES = [
  "Sender (untrusted metadata):",
  "```json",
  '{"label":"operator","id":"operator"}',
  "```",
];
const MODE_LINES = [
  "## Current Mode: Hybrid",
  "Execute the task first, then offer a brief relevant insight (1-2 sentences)",
  "if one naturally emerges from the context.",
];
const MIXED_STORED_TURN = [
  "System: [2026-07-03 19:50:20 GMT+8] exec finished: pnpm build",
  "System: exit 0",
  "",
  ...ENVELOPE_LINES,
  "",
  ...MODE_LINES,
  "",
  "[Thu 2026-12-24 20:22 GMT+8] 帮我看看这个报错",
].join("\n");
// A run prompt behind the envelope. No time line here on purpose: the prompt's opener is
// what identifies the row, not the line the heartbeat runner appends.
const HEARTBEAT_STORED_TURN = [
  "System: [2026-07-03 19:50:20 GMT+8] [Evolution Signal] 刚完成的任务涉及 5 次工具调用",
  "",
  ...ENVELOPE_LINES,
  "",
  ...MODE_LINES,
  "",
  "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。",
].join("\n");
// A reply may quote one of the context's headings; it is the bot's own words all the same.
const REPLY_QUOTING_CONTEXT = "## Current Mode: Hybrid\n这是我回复的第一段。\n\n第二段。";
// Two rows the engine really wrote, verbatim off a temporary gateway's transcript on
// 2026-12-25: a cron reminder turn and the evolution-signal turn of a 3-tool-call turn. Both
// lead with the drained events, carry the mode section ahead of the prompt and end on the
// appended time line; the evolution prompt came out in English.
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
// The transcript keeps a user row's words as one text block, not a string.
const engineRow = (text: string) => ({ role: "user", content: [{ type: "text", text }] });

describe("countSessionMessages", () => {
  let tmpDir = "";
  let storePath = "";
  const sessionId = "count-seq-session";

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-count-seq-"));
    storePath = path.join(tmpDir, "sessions.json");
  });
  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("matches readSessionMessages length, including multi-byte rows", () => {
    const lines = [
      { type: "session", version: 1, id: sessionId },
      { message: { role: "user", content: "你好，世界 — 多字节内容" } },
      { type: "compaction", id: "c1", timestamp: "2026-01-01T00:00:00Z" },
      { notAMessage: true },
    ];
    writeTranscript(tmpDir, sessionId, lines);
    const expected = readSessionMessages(sessionId, storePath).length;
    expect(expected).toBe(2);
    expect(countSessionMessages(sessionId, storePath)).toBe(expected);
  });

  test("incremental path counts appended rows without touching earlier bytes", () => {
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    fs.appendFileSync(
      transcriptPath,
      `\n${JSON.stringify({ message: { role: "user", content: "追加消息" } })}\n${JSON.stringify({ message: { role: "assistant", content: "reply" } })}\n`,
      "utf-8",
    );
    expect(countSessionMessages(sessionId, storePath)).toBe(4);
    // Idempotent at the same file state.
    expect(countSessionMessages(sessionId, storePath)).toBe(4);
  });

  test("falls back to a full recount when the file shrinks (compaction rewrite)", () => {
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    fs.writeFileSync(
      transcriptPath,
      `${JSON.stringify({ type: "session", version: 1, id: sessionId })}\n${JSON.stringify({ message: { role: "user", content: "compacted" } })}\n`,
      "utf-8",
    );
    expect(countSessionMessages(sessionId, storePath)).toBe(1);
  });
});

describe("readFirstUserMessageFromTranscript", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-session-fs-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  test.each([
    {
      sessionId: "test-session-1",
      lines: [
        JSON.stringify({ type: "session", version: 1, id: "test-session-1" }),
        JSON.stringify({ message: { role: "user", content: "Hello world" } }),
        JSON.stringify({ message: { role: "assistant", content: "Hi there" } }),
      ],
      expected: "Hello world",
    },
    {
      sessionId: "test-session-2",
      lines: [
        JSON.stringify({ type: "session", version: 1, id: "test-session-2" }),
        JSON.stringify({
          message: {
            role: "user",
            content: [{ type: "text", text: "Array message content" }],
          },
        }),
      ],
      expected: "Array message content",
    },
    {
      sessionId: "test-session-2b",
      lines: [
        JSON.stringify({ type: "session", version: 1, id: "test-session-2b" }),
        JSON.stringify({
          message: {
            role: "user",
            content: [{ type: "input_text", text: "Input text content" }],
          },
        }),
      ],
      expected: "Input text content",
    },
  ] as const)("extracts first user text for $sessionId", ({ sessionId, lines, expected }) => {
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");
    const result = readFirstUserMessageFromTranscript(sessionId, storePath);
    expect(result, sessionId).toBe(expected);
  });
  test("skips non-user messages to find first user message", () => {
    const sessionId = "test-session-3";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ type: "session", version: 1, id: sessionId }),
      JSON.stringify({ message: { role: "system", content: "System prompt" } }),
      JSON.stringify({ message: { role: "assistant", content: "Greeting" } }),
      JSON.stringify({ message: { role: "user", content: "First user question" } }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readFirstUserMessageFromTranscript(sessionId, storePath);
    expect(result).toBe("First user question");
  });

  test("skips inter-session user messages by default", () => {
    const sessionId = "test-session-inter-session";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({
        message: {
          role: "user",
          content: "Forwarded by session tool",
          provenance: { kind: "inter_session", sourceTool: "sessions_send" },
        },
      }),
      JSON.stringify({
        message: { role: "user", content: "Real user message" },
      }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readFirstUserMessageFromTranscript(sessionId, storePath);
    expect(result).toBe("Real user message");
  });

  test("returns null when no user messages exist", () => {
    const sessionId = "test-session-4";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ type: "session", version: 1, id: sessionId }),
      JSON.stringify({ message: { role: "system", content: "System prompt" } }),
      JSON.stringify({ message: { role: "assistant", content: "Greeting" } }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readFirstUserMessageFromTranscript(sessionId, storePath);
    expect(result).toBeNull();
  });

  test("handles malformed JSON lines gracefully", () => {
    const sessionId = "test-session-5";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      "not valid json",
      JSON.stringify({ message: { role: "user", content: "Valid message" } }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readFirstUserMessageFromTranscript(sessionId, storePath);
    expect(result).toBe("Valid message");
  });

  test("returns null for empty content", () => {
    const sessionId = "test-session-8";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ message: { role: "user", content: "" } }),
      JSON.stringify({ message: { role: "user", content: "Second message" } }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readFirstUserMessageFromTranscript(sessionId, storePath);
    expect(result).toBe("Second message");
  });

  test("gives the user's words when the first turn carries the envelope and the context", () => {
    const sessionId = "stored-turn-first";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      { message: { role: "user", content: STORED_USER_TURN } },
      { message: { role: "assistant", content: "很适合" } },
    ]);

    expect(readFirstUserMessageFromTranscript(sessionId, storePath)).toBe(USER_WORDS);
  });

  test("skips a heartbeat turn to find the first real user message", () => {
    const sessionId = "stored-turn-first-heartbeat";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      { message: { role: "user", content: HEARTBEAT_TURN } },
      { message: { role: "assistant", content: "我评估了一下——不值得" } },
      { message: { role: "user", content: "重新部署一下网关" } },
    ]);

    expect(readFirstUserMessageFromTranscript(sessionId, storePath)).toBe("重新部署一下网关");
  });

  test("reads a mixed row's own words for the title", () => {
    const sessionId = "stored-turn-first-mixed";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      { message: { role: "user", content: MIXED_EVENT_TURN } },
      { message: { role: "assistant", content: "好的" } },
    ]);

    expect(readFirstUserMessageFromTranscript(sessionId, storePath)).toBe("帮我看看这个报错");
  });

  test("reads only the words of a mixed row in its stored order (events, envelope, context, stamp)", () => {
    const sessionId = "stored-turn-first-mixed-stored-order";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      { message: { role: "user", content: MIXED_STORED_TURN } },
      { message: { role: "assistant", content: "好的" } },
    ]);

    expect(readFirstUserMessageFromTranscript(sessionId, storePath)).toBe("帮我看看这个报错");
  });

  test("skips a heartbeat row whose run prompt sits behind the envelope, time line or not", () => {
    const sessionId = "stored-turn-first-heartbeat-stored-order";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      { message: { role: "user", content: HEARTBEAT_STORED_TURN } },
      { message: { role: "assistant", content: "我评估了一下——不值得" } },
      { message: { role: "user", content: STORED_USER_TURN } },
    ]);

    expect(readFirstUserMessageFromTranscript(sessionId, storePath)).toBe(USER_WORDS);
  });
});

describe("readLastMessagePreviewFromTranscript", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-session-fs-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  test("returns null for empty file", () => {
    const sessionId = "test-last-empty";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcriptPath, "", "utf-8");

    const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
    expect(result).toBeNull();
  });

  test.each([
    {
      sessionId: "test-last-user",
      lines: [
        JSON.stringify({ message: { role: "user", content: "First user" } }),
        JSON.stringify({ message: { role: "assistant", content: "First assistant" } }),
        JSON.stringify({ message: { role: "user", content: "Last user message" } }),
      ],
      expected: "Last user message",
    },
    {
      sessionId: "test-last-assistant",
      lines: [
        JSON.stringify({ message: { role: "user", content: "User question" } }),
        JSON.stringify({ message: { role: "assistant", content: "Final assistant reply" } }),
      ],
      expected: "Final assistant reply",
    },
  ] as const)(
    "returns the last user or assistant message from transcript for $sessionId",
    ({ sessionId, lines, expected }) => {
      const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
      fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");
      const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
      expect(result).toBe(expected);
    },
  );

  test("skips system messages to find last user/assistant", () => {
    const sessionId = "test-last-skip-system";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ message: { role: "user", content: "Real last" } }),
      JSON.stringify({ message: { role: "system", content: "System at end" } }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
    expect(result).toBe("Real last");
  });

  test("returns null when no user/assistant messages exist", () => {
    const sessionId = "test-last-no-match";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ type: "session", version: 1, id: sessionId }),
      JSON.stringify({ message: { role: "system", content: "Only system" } }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
    expect(result).toBeNull();
  });

  test("handles malformed JSON lines gracefully (last preview)", () => {
    const sessionId = "test-last-malformed";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ message: { role: "user", content: "Valid first" } }),
      "not valid json at end",
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
    expect(result).toBe("Valid first");
  });

  test.each([
    {
      sessionId: "test-last-array",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Array content response" }],
      },
      expected: "Array content response",
    },
    {
      sessionId: "test-last-output-text",
      message: {
        role: "assistant",
        content: [{ type: "output_text", text: "Output text response" }],
      },
      expected: "Output text response",
    },
  ] as const)(
    "handles array/output_text content format for $sessionId",
    ({ sessionId, message, expected }) => {
      const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
      fs.writeFileSync(transcriptPath, JSON.stringify({ message }), "utf-8");
      const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
      expect(result, sessionId).toBe(expected);
    },
  );

  test("skips empty content to find previous message", () => {
    const sessionId = "test-last-skip-empty";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ message: { role: "assistant", content: "Has content" } }),
      JSON.stringify({ message: { role: "user", content: "" } }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
    expect(result).toBe("Has content");
  });

  test("reads from end of large file (16KB window)", () => {
    const sessionId = "test-last-large";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const padding = JSON.stringify({ message: { role: "user", content: "x".repeat(500) } });
    const lines: string[] = [];
    for (let i = 0; i < 30; i++) {
      lines.push(padding);
    }
    lines.push(JSON.stringify({ message: { role: "assistant", content: "Last in large file" } }));
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
    expect(result).toBe("Last in large file");
  });

  test("handles valid UTF-8 content", () => {
    const sessionId = "test-last-utf8";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const validLine = JSON.stringify({
      message: { role: "user", content: "Valid UTF-8: 你好世界 🌍" },
    });
    fs.writeFileSync(transcriptPath, validLine, "utf-8");

    const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
    expect(result).toBe("Valid UTF-8: 你好世界 🌍");
  });

  test("strips inline directives from last preview text", () => {
    const sessionId = "test-last-strip-inline-directives";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({
        message: {
          role: "assistant",
          content: "Hello [[reply_to_current]] world [[audio_as_voice]]",
        },
      }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const result = readLastMessagePreviewFromTranscript(sessionId, storePath);
    expect(result).toBe("Hello  world");
  });
});

describe("shared transcript read behaviors", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-session-fs-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  test("returns null for missing transcript files", () => {
    expect(readFirstUserMessageFromTranscript("missing-session", storePath)).toBeNull();
    expect(readLastMessagePreviewFromTranscript("missing-session", storePath)).toBeNull();
  });

  test("uses sessionFile overrides when provided", () => {
    const sessionId = "test-shared-custom";
    const firstPath = path.join(tmpDir, "custom-first.jsonl");
    const lastPath = path.join(tmpDir, "custom-last.jsonl");

    fs.writeFileSync(
      firstPath,
      [
        JSON.stringify({ type: "session", version: 1, id: sessionId }),
        JSON.stringify({ message: { role: "user", content: "Custom file message" } }),
      ].join("\n"),
      "utf-8",
    );
    fs.writeFileSync(
      lastPath,
      JSON.stringify({ message: { role: "assistant", content: "Custom file last" } }),
      "utf-8",
    );

    expect(readFirstUserMessageFromTranscript(sessionId, storePath, firstPath)).toBe(
      "Custom file message",
    );
    expect(readLastMessagePreviewFromTranscript(sessionId, storePath, lastPath)).toBe(
      "Custom file last",
    );
  });

  test("trims whitespace in extracted previews", () => {
    const firstSessionId = "test-shared-first-trim";
    const lastSessionId = "test-shared-last-trim";

    fs.writeFileSync(
      path.join(tmpDir, `${firstSessionId}.jsonl`),
      JSON.stringify({ message: { role: "user", content: "  Padded message  " } }),
      "utf-8",
    );
    fs.writeFileSync(
      path.join(tmpDir, `${lastSessionId}.jsonl`),
      JSON.stringify({ message: { role: "assistant", content: "  Padded response  " } }),
      "utf-8",
    );

    expect(readFirstUserMessageFromTranscript(firstSessionId, storePath)).toBe("Padded message");
    expect(readLastMessagePreviewFromTranscript(lastSessionId, storePath)).toBe("Padded response");
  });

  test("gives the user's words when the last message is a stored turn with the context", () => {
    const sessionId = "stored-turn-last-user";
    writeTranscript(tmpDir, sessionId, [
      { message: { role: "user", content: "第一句" } },
      { message: { role: "assistant", content: "好的" } },
      { message: { role: "user", content: STORED_USER_TURN } },
    ]);

    expect(readLastMessagePreviewFromTranscript(sessionId, storePath)).toBe(USER_WORDS);
  });

  test("leaves a reply that opens with one of the context's headings as written", () => {
    const sessionId = "stored-turn-last-reply";
    writeTranscript(tmpDir, sessionId, [
      { message: { role: "user", content: "你的提示词是怎么组织的" } },
      { message: { role: "assistant", content: REPLY_QUOTING_CONTEXT } },
    ]);

    expect(readLastMessagePreviewFromTranscript(sessionId, storePath)).toBe(REPLY_QUOTING_CONTEXT);
  });

  test("falls back past a heartbeat turn to the last message a person wrote or read", () => {
    const sessionId = "stored-turn-last-heartbeat";
    writeTranscript(tmpDir, sessionId, [
      { message: { role: "user", content: "第一句" } },
      { message: { role: "assistant", content: "好的" } },
      { message: { role: "user", content: HEARTBEAT_TURN } },
      { message: { role: "assistant", content: "我评估了一下——不值得" } },
      { message: { role: "user", content: HEARTBEAT_TURN } },
    ]);

    expect(readLastMessagePreviewFromTranscript(sessionId, storePath)).toBe("我评估了一下——不值得");
  });

  test("reads a mixed row's own words for the preview", () => {
    const sessionId = "stored-turn-last-mixed";
    writeTranscript(tmpDir, sessionId, [
      { message: { role: "assistant", content: "上一条回复" } },
      { message: { role: "user", content: MIXED_EVENT_TURN } },
    ]);

    expect(readLastMessagePreviewFromTranscript(sessionId, storePath)).toBe("帮我看看这个报错");
  });

  test("previews only the words of a mixed row in its stored order (events, envelope, context, stamp)", () => {
    const sessionId = "stored-turn-last-mixed-stored-order";
    writeTranscript(tmpDir, sessionId, [
      { message: { role: "assistant", content: "上一条回复" } },
      { message: { role: "user", content: MIXED_STORED_TURN } },
    ]);

    expect(readLastMessagePreviewFromTranscript(sessionId, storePath)).toBe("帮我看看这个报错");
  });

  test("falls back past a heartbeat row whose run prompt sits behind the envelope, time line or not", () => {
    const sessionId = "stored-turn-last-heartbeat-stored-order";
    writeTranscript(tmpDir, sessionId, [
      { message: { role: "assistant", content: "上一条回复" } },
      { message: { role: "user", content: HEARTBEAT_STORED_TURN } },
    ]);

    expect(readLastMessagePreviewFromTranscript(sessionId, storePath)).toBe("上一条回复");
  });

  test("falls back past the rows the engine wrote for a cron reminder and an evolution signal", () => {
    const sessionId = "stored-turn-last-engine-rows";
    writeTranscript(tmpDir, sessionId, [
      { message: { role: "user", content: "第一句" } },
      { message: { role: "assistant", content: "好的" } },
      { message: engineRow(ENGINE_CRON_REMINDER_TURN) },
      { message: engineRow(ENGINE_EVOLUTION_SIGNAL_TURN) },
    ]);

    expect(readLastMessagePreviewFromTranscript(sessionId, storePath)).toBe("好的");
  });
});

describe("stored turns in the title fields of a session", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-session-fs-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  test("the title comes from the user's words and the preview from the last message as shown", () => {
    const sessionId = "stored-turn-title-fields";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      { message: { role: "user", content: STORED_USER_TURN } },
      { message: { role: "assistant", content: REPLY_QUOTING_CONTEXT } },
    ]);

    expect(readSessionTitleFieldsFromTranscript(sessionId, storePath)).toEqual({
      firstUserMessage: USER_WORDS,
      lastMessagePreview: REPLY_QUOTING_CONTEXT,
    });
  });

  test("a session that opens on a row the engine wrote is titled by the first words a person wrote", () => {
    const sessionId = "stored-turn-title-engine-rows";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      { message: engineRow(ENGINE_EVOLUTION_SIGNAL_TURN) },
      { message: { role: "assistant", content: "评估：不值得保存" } },
      { message: { role: "user", content: "你的系统环境适合你工作吗" } },
      { message: engineRow(ENGINE_CRON_REMINDER_TURN) },
    ]);

    expect(readSessionTitleFieldsFromTranscript(sessionId, storePath)).toEqual({
      firstUserMessage: "你的系统环境适合你工作吗",
      lastMessagePreview: "你的系统环境适合你工作吗",
    });
  });
});

describe("readSessionTitleFieldsFromTranscript cache", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-session-fs-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  test("returns cached values without re-reading when unchanged", () => {
    const sessionId = "test-cache-1";
    writeTranscript(tmpDir, sessionId, buildBasicSessionTranscript(sessionId));

    const readSpy = vi.spyOn(fs, "readSync");

    const first = readSessionTitleFieldsFromTranscript(sessionId, storePath);
    const readsAfterFirst = readSpy.mock.calls.length;
    expect(readsAfterFirst).toBeGreaterThan(0);

    const second = readSessionTitleFieldsFromTranscript(sessionId, storePath);
    expect(second).toEqual(first);
    expect(readSpy.mock.calls.length).toBe(readsAfterFirst);
    readSpy.mockRestore();
  });

  test("invalidates cache when transcript changes", () => {
    const sessionId = "test-cache-2";
    const transcriptPath = writeTranscript(
      tmpDir,
      sessionId,
      buildBasicSessionTranscript(sessionId, "First", "Old"),
    );

    const readSpy = vi.spyOn(fs, "readSync");

    const first = readSessionTitleFieldsFromTranscript(sessionId, storePath);
    const readsAfterFirst = readSpy.mock.calls.length;
    expect(first.lastMessagePreview).toBe("Old");

    fs.appendFileSync(
      transcriptPath,
      `\n${JSON.stringify({ message: { role: "assistant", content: "New" } })}`,
      "utf-8",
    );

    const second = readSessionTitleFieldsFromTranscript(sessionId, storePath);
    expect(second.lastMessagePreview).toBe("New");
    expect(readSpy.mock.calls.length).toBeGreaterThan(readsAfterFirst);
    readSpy.mockRestore();
  });
});

describe("readSessionMessages", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-session-fs-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  test("includes synthetic compaction markers for compaction entries", () => {
    const sessionId = "test-session-compaction";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({ type: "session", version: 1, id: sessionId }),
      JSON.stringify({ message: { role: "user", content: "Hello" } }),
      JSON.stringify({
        type: "compaction",
        id: "comp-1",
        timestamp: "2026-02-07T00:00:00.000Z",
        summary: "Compacted history",
        firstKeptEntryId: "x",
        tokensBefore: 123,
      }),
      JSON.stringify({ message: { role: "assistant", content: "World" } }),
    ];
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");

    const out = readSessionMessages(sessionId, storePath);
    expect(out).toHaveLength(3);
    const marker = out[1] as {
      role: string;
      content?: Array<{ text?: string }>;
      __kaijibot?: { kind?: string; id?: string };
      timestamp?: number;
    };
    expect(marker.role).toBe("system");
    expect(marker.content?.[0]?.text).toBe("Compaction");
    expect(marker.__kaijibot?.kind).toBe("compaction");
    expect(marker.__kaijibot?.id).toBe("comp-1");
    expect(typeof marker.timestamp).toBe("number");
  });

  test.each([
    {
      sessionId: "cross-agent-default-root",
      sessionFileParts: ["agents", "ops", "sessions", "cross-agent-default-root.jsonl"],
      wrongStorePathParts: ["agents", "main", "sessions", "sessions.json"],
      message: { role: "user", content: "from-ops" },
    },
    {
      sessionId: "cross-agent-custom-root",
      sessionFileParts: ["custom", "agents", "ops", "sessions", "cross-agent-custom-root.jsonl"],
      wrongStorePathParts: ["custom", "agents", "main", "sessions", "sessions.json"],
      message: { role: "assistant", content: "from-custom-ops" },
    },
  ] as const)(
    "reads cross-agent absolute sessionFile across store-root layouts for $sessionId",
    ({ sessionId, sessionFileParts, wrongStorePathParts, message }) => {
      const sessionFile = path.join(tmpDir, ...sessionFileParts);
      const wrongStorePath = path.join(tmpDir, ...wrongStorePathParts);
      fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
      fs.writeFileSync(
        sessionFile,
        [
          JSON.stringify({ type: "session", version: 1, id: sessionId }),
          JSON.stringify({ message }),
        ].join("\n"),
        "utf-8",
      );

      const out = readSessionMessages(sessionId, wrongStorePath, sessionFile);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject(message);
      expect((out[0] as { __kaijibot?: { seq?: number } }).__kaijibot?.seq).toBe(1);
    },
  );
});

describe("readSessionPreviewItemsFromTranscript", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-session-preview-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  function writeTranscriptLines(sessionId: string, lines: string[]) {
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcriptPath, lines.join("\n"), "utf-8");
  }

  function readPreview(sessionId: string, maxItems = 3, maxChars = 120) {
    return readSessionPreviewItemsFromTranscript(
      sessionId,
      storePath,
      undefined,
      undefined,
      maxItems,
      maxChars,
    );
  }

  test("returns recent preview items with tool summary", () => {
    const sessionId = "preview-session";
    const lines = createToolSummaryPreviewTranscriptLines(sessionId);
    writeTranscriptLines(sessionId, lines);
    const result = readPreview(sessionId);

    expect(result.map((item) => item.role)).toEqual(["assistant", "tool", "assistant"]);
    expect(result[1]?.text).toContain("call weather");
  });

  test("a stored user turn is previewed by its words; a reply keeps the heading it quotes", () => {
    const sessionId = "stored-turn-preview";
    writeTranscriptLines(
      sessionId,
      [
        { message: { role: "user", content: STORED_USER_TURN } },
        { message: { role: "assistant", content: REPLY_QUOTING_CONTEXT } },
      ].map((line) => JSON.stringify(line)),
    );

    expect(readPreview(sessionId)).toEqual([
      { role: "user", text: USER_WORDS },
      { role: "assistant", text: REPLY_QUOTING_CONTEXT },
    ]);
  });

  test("a heartbeat turn is no preview item; a mixed row in its stored order previews as the words", () => {
    // Review 2026-12-25: the preview items only stripped the envelope, so the drained events
    // and the run prompt of an evolution turn were listed as something the user said.
    const sessionId = "system-event-turn-preview";
    writeTranscriptLines(
      sessionId,
      [
        { message: { role: "user", content: "先跑一下构建" } },
        { message: { role: "user", content: HEARTBEAT_STORED_TURN } },
        { message: { role: "assistant", content: "我评估了一下——不值得" } },
        { message: { role: "user", content: MIXED_STORED_TURN } },
      ].map((line) => JSON.stringify(line)),
    );

    expect(readPreview(sessionId, 10)).toEqual([
      { role: "user", text: "先跑一下构建" },
      { role: "assistant", text: "我评估了一下——不值得" },
      { role: "user", text: "帮我看看这个报错" },
    ]);
  });

  test("rows the engine wrote for a cron reminder and an evolution signal are no preview items", () => {
    const sessionId = "system-event-turn-preview-engine-rows";
    writeTranscriptLines(
      sessionId,
      [
        { message: { role: "user", content: "先跑一下构建" } },
        { message: engineRow(ENGINE_CRON_REMINDER_TURN) },
        { message: { role: "assistant", content: "提醒已处理" } },
        { message: engineRow(ENGINE_EVOLUTION_SIGNAL_TURN) },
        { message: { role: "assistant", content: "评估：不值得保存" } },
      ].map((line) => JSON.stringify(line)),
    );

    expect(readPreview(sessionId, 10)).toEqual([
      { role: "user", text: "先跑一下构建" },
      { role: "assistant", text: "提醒已处理" },
      { role: "assistant", text: "评估：不值得保存" },
    ]);
  });

  test("detects tool calls from tool_use/tool_call blocks and toolName field", () => {
    const sessionId = "preview-session-tools";
    const lines = [
      JSON.stringify({ type: "session", version: 1, id: sessionId }),
      JSON.stringify({ message: { role: "assistant", content: "Hi" } }),
      JSON.stringify({
        message: {
          role: "assistant",
          toolName: "camera",
          content: [
            { type: "tool_use", name: "read" },
            { type: "tool_call", name: "write" },
          ],
        },
      }),
      JSON.stringify({ message: { role: "assistant", content: "Done" } }),
    ];
    writeTranscriptLines(sessionId, lines);
    const result = readPreview(sessionId);

    expect(result.map((item) => item.role)).toEqual(["assistant", "tool", "assistant"]);
    expect(result[1]?.text).toContain("call");
    expect(result[1]?.text).toContain("camera");
    expect(result[1]?.text).toContain("read");
    // Preview text may not list every tool name; it should at least hint there were multiple calls.
    expect(result[1]?.text).toMatch(/\+\d+/);
  });

  test("truncates preview text to max chars", () => {
    const sessionId = "preview-truncate";
    const longText = "a".repeat(60);
    const lines = [JSON.stringify({ message: { role: "assistant", content: longText } })];
    writeTranscriptLines(sessionId, lines);
    const result = readPreview(sessionId, 1, 24);

    expect(result).toHaveLength(1);
    expect(result[0]?.text.length).toBe(24);
    expect(result[0]?.text.endsWith("...")).toBe(true);
  });

  test("strips inline directives from preview items", () => {
    const sessionId = "preview-strip-inline-directives";
    const lines = [
      JSON.stringify({
        message: {
          role: "assistant",
          content: "A [[reply_to:abc-123]] B [[audio_as_voice]]",
        },
      }),
    ];
    writeTranscriptLines(sessionId, lines);
    const result = readPreview(sessionId, 1, 120);

    expect(result).toHaveLength(1);
    expect(result[0]?.text).toBe("A  B");
  });

  test("prefers final_answer text for assistant preview items", () => {
    const sessionId = "preview-final-answer";
    const lines = [
      JSON.stringify({
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "thinking like caveman",
              textSignature: JSON.stringify({ v: 1, id: "msg_commentary", phase: "commentary" }),
            },
            {
              type: "text",
              text: "Actual final answer",
              textSignature: JSON.stringify({ v: 1, id: "msg_final", phase: "final_answer" }),
            },
          ],
        },
      }),
    ];
    writeTranscriptLines(sessionId, lines);
    const result = readPreview(sessionId, 1, 120);

    expect(result).toHaveLength(1);
    expect(result[0]?.text).toBe("Actual final answer");
  });

  test("hides commentary-only assistant preview items", () => {
    const sessionId = "preview-commentary-only";
    const lines = [
      JSON.stringify({
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "thinking like caveman",
              textSignature: JSON.stringify({ v: 1, id: "msg_commentary", phase: "commentary" }),
            },
          ],
        },
      }),
    ];
    writeTranscriptLines(sessionId, lines);
    const result = readPreview(sessionId, 1, 120);

    expect(result).toHaveLength(0);
  });
});

describe("readLatestSessionUsageFromTranscript", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-session-usage-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  test("returns the latest assistant usage snapshot and skips delivery mirrors", () => {
    const sessionId = "usage-session";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      {
        message: {
          role: "assistant",
          provider: "openai",
          model: "gpt-5.4",
          usage: {
            input: 1200,
            output: 300,
            cacheRead: 50,
            cost: { total: 0.0042 },
          },
        },
      },
      {
        message: {
          role: "assistant",
          provider: "kaijibot",
          model: "delivery-mirror",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      },
    ]);

    expect(readLatestSessionUsageFromTranscript(sessionId, storePath)).toEqual({
      modelProvider: "openai",
      model: "gpt-5.4",
      inputTokens: 1200,
      outputTokens: 300,
      cacheRead: 50,
      totalTokens: 1250,
      totalTokensFresh: true,
      costUsd: 0.0042,
    });
  });

  test("keeps the last real model when a gateway-injected notice follows it", () => {
    // A notice the gateway writes into the transcript (a stop, a failure) is stored as an
    // assistant row with provider kaijibot / model gateway-injected. It is not model output and
    // must not become the session's model: the row showed `kaijibot/gateway-injected` until the
    // next real turn (2026-12-28).
    const sessionId = "usage-gateway-injected";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      {
        message: {
          role: "assistant",
          provider: "openai",
          model: "gpt-5.4",
          usage: {
            input: 1200,
            output: 300,
            cacheRead: 50,
            cost: { total: 0.0042 },
          },
        },
      },
      {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "⚠️ stopped" }],
          stopReason: "stop",
          provider: "kaijibot",
          model: "gateway-injected",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        },
      },
    ]);

    expect(readLatestSessionUsageFromTranscript(sessionId, storePath)).toMatchObject({
      modelProvider: "openai",
      model: "gpt-5.4",
      inputTokens: 1200,
      outputTokens: 300,
      cacheRead: 50,
    });
  });

  test("aggregates assistant usage across the full transcript and keeps the latest context snapshot", () => {
    const sessionId = "usage-aggregate";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      {
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-sonnet-4-6",
          usage: {
            input: 1_800,
            output: 400,
            cacheRead: 600,
            cost: { total: 0.0055 },
          },
        },
      },
      {
        message: {
          role: "assistant",
          usage: {
            input: 2_400,
            output: 250,
            cacheRead: 900,
            cost: { total: 0.006 },
          },
        },
      },
    ]);

    const snapshot = readLatestSessionUsageFromTranscript(sessionId, storePath);
    expect(snapshot).toMatchObject({
      modelProvider: "anthropic",
      model: "claude-sonnet-4-6",
      inputTokens: 4200,
      outputTokens: 650,
      cacheRead: 1500,
      totalTokens: 3300,
      totalTokensFresh: true,
    });
    expect(snapshot?.costUsd).toBeCloseTo(0.0115, 8);
  });

  test("reads earlier assistant usage outside the old tail window", () => {
    const sessionId = "usage-full-transcript";
    const filler = "x".repeat(20_000);
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      {
        message: {
          role: "assistant",
          provider: "openai",
          model: "gpt-5.4",
          usage: {
            input: 1_000,
            output: 200,
            cacheRead: 100,
            cost: { total: 0.0042 },
          },
        },
      },
      ...Array.from({ length: 80 }, () => ({ message: { role: "user", content: filler } })),
      {
        message: {
          role: "assistant",
          provider: "openai",
          model: "gpt-5.4",
          usage: {
            input: 500,
            output: 150,
            cacheRead: 50,
            cost: { total: 0.0021 },
          },
        },
      },
    ]);

    const snapshot = readLatestSessionUsageFromTranscript(sessionId, storePath);
    expect(snapshot).toMatchObject({
      modelProvider: "openai",
      model: "gpt-5.4",
      inputTokens: 1500,
      outputTokens: 350,
      cacheRead: 150,
      totalTokens: 550,
      totalTokensFresh: true,
    });
    expect(snapshot?.costUsd).toBeCloseTo(0.0063, 8);
  });

  test("returns null when the transcript has no assistant usage snapshot", () => {
    const sessionId = "usage-empty";
    writeTranscript(tmpDir, sessionId, [
      { type: "session", version: 1, id: sessionId },
      { message: { role: "user", content: "hello" } },
      { message: { role: "assistant", content: "hi" } },
    ]);

    expect(readLatestSessionUsageFromTranscript(sessionId, storePath)).toBeNull();
  });
});

describe("resolveSessionTranscriptCandidates", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("fallback candidate uses KAIJIBOT_HOME instead of os.homedir()", () => {
    vi.stubEnv("KAIJIBOT_HOME", "/srv/kaijibot-home");
    vi.stubEnv("HOME", "/home/other");

    const candidates = resolveSessionTranscriptCandidates("sess-1", undefined);
    const fallback = candidates[candidates.length - 1];
    expect(fallback).toBe(
      path.join(path.resolve("/srv/kaijibot-home"), ".kaijibot", "sessions", "sess-1.jsonl"),
    );
  });
});

describe("resolveSessionTranscriptCandidates safety", () => {
  test.each([
    {
      storePath: "/tmp/kaijibot/agents/main/sessions/sessions.json",
      sessionFile: "/tmp/kaijibot/agents/ops/sessions/sess-safe.jsonl",
    },
    {
      storePath: "/srv/custom/agents/main/sessions/sessions.json",
      sessionFile: "/srv/custom/agents/ops/sessions/sess-safe.jsonl",
    },
  ] as const)(
    "keeps cross-agent absolute sessionFile candidate for $storePath",
    ({ storePath, sessionFile }) => {
      const candidates = resolveSessionTranscriptCandidates("sess-safe", storePath, sessionFile);
      expect(candidates.map((value) => path.resolve(value))).toContain(path.resolve(sessionFile));
    },
  );

  test("drops unsafe session IDs instead of producing traversal paths", () => {
    const candidates = resolveSessionTranscriptCandidates(
      "../etc/passwd",
      "/tmp/kaijibot/agents/main/sessions/sessions.json",
    );

    expect(candidates).toEqual([]);
  });

  test("drops unsafe sessionFile candidates and keeps safe fallbacks", () => {
    const storePath = "/tmp/kaijibot/agents/main/sessions/sessions.json";
    const candidates = resolveSessionTranscriptCandidates(
      "sess-safe",
      storePath,
      "../../etc/passwd",
    );
    const normalizedCandidates = candidates.map((value) => path.resolve(value));
    const expectedFallback = path.resolve(path.dirname(storePath), "sess-safe.jsonl");

    expect(candidates.some((value) => value.includes("etc/passwd"))).toBe(false);
    expect(normalizedCandidates).toContain(expectedFallback);
  });

  test("prefers the current sessionId transcript before a stale sessionFile candidate", () => {
    const storePath = "/tmp/kaijibot/agents/main/sessions/sessions.json";
    const candidates = resolveSessionTranscriptCandidates(
      "11111111-1111-4111-8111-111111111111",
      storePath,
      "/tmp/kaijibot/agents/main/sessions/22222222-2222-4222-8222-222222222222.jsonl",
    );

    expect(candidates[0]).toBe(
      path.resolve("/tmp/kaijibot/agents/main/sessions/11111111-1111-4111-8111-111111111111.jsonl"),
    );
    expect(candidates).toContain(
      path.resolve("/tmp/kaijibot/agents/main/sessions/22222222-2222-4222-8222-222222222222.jsonl"),
    );
  });

  test("keeps explicit custom sessionFile ahead of synthesized fallback", () => {
    const storePath = "/tmp/kaijibot/agents/main/sessions/sessions.json";
    const sessionFile = "/tmp/kaijibot/agents/main/sessions/custom-transcript.jsonl";
    const candidates = resolveSessionTranscriptCandidates(
      "11111111-1111-4111-8111-111111111111",
      storePath,
      sessionFile,
    );

    expect(candidates[0]).toBe(path.resolve(sessionFile));
  });

  test("keeps custom topic-like transcript paths ahead of synthesized fallback", () => {
    const storePath = "/tmp/kaijibot/agents/main/sessions/sessions.json";
    const sessionFile = "/tmp/kaijibot/agents/main/sessions/custom-topic-notes.jsonl";
    const candidates = resolveSessionTranscriptCandidates(
      "11111111-1111-4111-8111-111111111111",
      storePath,
      sessionFile,
    );

    expect(candidates[0]).toBe(path.resolve(sessionFile));
  });

  test("keeps forked transcript paths ahead of synthesized fallback", () => {
    const storePath = "/tmp/kaijibot/agents/main/sessions/sessions.json";
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const sessionFile =
      "/tmp/kaijibot/agents/main/sessions/2026-03-23T16-30-00-000Z_11111111-1111-4111-8111-111111111111.jsonl";
    const candidates = resolveSessionTranscriptCandidates(sessionId, storePath, sessionFile);

    expect(candidates[0]).toBe(path.resolve(sessionFile));
  });

  test("keeps timestamped custom transcript paths ahead of synthesized fallback", () => {
    const storePath = "/tmp/kaijibot/agents/main/sessions/sessions.json";
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const sessionFile = "/tmp/kaijibot/agents/main/sessions/2026-03-23T16-30-00-000Z_notes.jsonl";
    const candidates = resolveSessionTranscriptCandidates(sessionId, storePath, sessionFile);

    expect(candidates[0]).toBe(path.resolve(sessionFile));
  });

  test("still treats generated topic transcripts from another session as stale", () => {
    const storePath = "/tmp/kaijibot/agents/main/sessions/sessions.json";
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const staleSessionFile =
      "/tmp/kaijibot/agents/main/sessions/22222222-2222-4222-8222-222222222222-topic-thread.jsonl";
    const candidates = resolveSessionTranscriptCandidates(sessionId, storePath, staleSessionFile);

    expect(candidates[0]).toBe(
      path.resolve("/tmp/kaijibot/agents/main/sessions/11111111-1111-4111-8111-111111111111.jsonl"),
    );
    expect(candidates).toContain(path.resolve(staleSessionFile));
  });
});

describe("archiveSessionTranscripts", () => {
  let tmpDir: string;
  let storePath: string;

  registerTempSessionStore("kaijibot-archive-test-", (nextTmpDir, nextStorePath) => {
    tmpDir = nextTmpDir;
    storePath = nextStorePath;
  });

  beforeAll(() => {
    vi.stubEnv("KAIJIBOT_HOME", tmpDir);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  test.each([
    {
      sessionId: "sess-archive-1",
      transcriptFileName: "sess-archive-1.jsonl",
      buildArgs: () => ({ sessionId: "sess-archive-1", storePath, reason: "reset" as const }),
    },
    {
      sessionId: "sess-archive-2",
      transcriptFileName: "custom-transcript.jsonl",
      buildArgs: () => ({
        sessionId: "sess-archive-2",
        storePath: undefined,
        sessionFile: path.join(tmpDir, "custom-transcript.jsonl"),
        reason: "reset" as const,
      }),
    },
  ] as const)(
    "archives transcript from default and explicit sessionFile path for $sessionId",
    ({ transcriptFileName, buildArgs }) => {
      const transcriptPath = path.join(tmpDir, transcriptFileName);
      const args = buildArgs();
      fs.writeFileSync(transcriptPath, '{"type":"session"}\n', "utf-8");
      const archived = archiveSessionTranscripts(args);
      expect(archived).toHaveLength(1);
      expect(archived[0]).toContain(".reset.");
      expect(fs.existsSync(transcriptPath)).toBe(false);
      expect(fs.existsSync(archived[0])).toBe(true);
    },
  );

  test("returns empty array when no transcript files exist", () => {
    const archived = archiveSessionTranscripts({
      sessionId: "nonexistent-session",
      storePath,
      reason: "reset",
    });

    expect(archived).toEqual([]);
  });

  test("skips files that do not exist and archives only existing ones", () => {
    const sessionId = "sess-archive-3";
    const transcriptPath = path.join(tmpDir, `${sessionId}.jsonl`);
    fs.writeFileSync(transcriptPath, '{"type":"session"}\n', "utf-8");

    const archived = archiveSessionTranscripts({
      sessionId,
      storePath,
      sessionFile: "/nonexistent/path/file.jsonl",
      reason: "deleted",
    });

    expect(archived).toHaveLength(1);
    expect(archived[0]).toContain(".deleted.");
    expect(fs.existsSync(transcriptPath)).toBe(false);
  });
});

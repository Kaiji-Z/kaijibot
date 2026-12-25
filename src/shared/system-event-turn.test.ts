import { describe, expect, it } from "vitest";
import { appendCronStyleCurrentTimeLine } from "../agents/current-time.js";
import { HEARTBEAT_PROMPT } from "../auto-reply/heartbeat.js";
import { drainFormattedSystemEvents } from "../auto-reply/reply/session-system-events.js";
import type { KaijiBotConfig } from "../config/config.js";
import {
  PERIODIC_TASKS_PROMPT_OPENER,
  buildCronEventPrompt,
  buildEvolutionEventPrompt,
  buildExecEventPrompt,
  buildInsightEventPrompt,
} from "../infra/heartbeat-events-filter.js";
import { enqueueSystemEvent } from "../infra/system-events.js";
import {
  RUN_PROMPT_OPENERS,
  isInternalRunPrompt,
  splitDrainedSystemEvents,
  stripSystemEventTurn,
} from "./system-event-turn.js";

// A heartbeat/evolution turn is stored as ONE user row whose text is the drained
// `System:` event block in front of the run's prompt body (drainFormattedSystemEvents
// + prependEvents, then appendCronStyleCurrentTimeLine). The display surfaces (gateway
// chat.history sanitize, Control UI timeline) must judge it off that shape. The openers
// here are pinned against the REAL prompt builders below so a wording edit cannot
// silently unhide the turns (same drift-guard style as per-turn-context.test.ts).
//
// The rule only ever judges a row that OPENS with a stamped event line. A row without
// that block is a person's message whatever it says — review 2026-12-25: the first cut
// judged every user row and hid 「Read HEARTBEAT.md if it exists 这句提示词是什么意思」.

const EVENT_STAMP = "[2026-07-03 19:50:20 GMT+8]";

// The heartbeat drain shape (pinned verbatim in gateway chat-sanitize.test.ts).
const SIGNAL_BLOCK =
  `System: ${EVENT_STAMP} [Evolution Signal] 刚完成的任务涉及 5 次工具调用\n` +
  "System:\nSystem: 请根据对话上下文自主判断";

// The envelope and the per-turn context as a stored user turn carries them (session file
// 2026-11-28): the sender block, the mode section, then the stamp and the words.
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
const WORDS = "[Thu 2026-12-24 20:22 GMT+8] 帮我看看这个报错";

/** Stands in for each surface's own stripper (the UI's stripUserTurn, the gateway's). */
const stripEnvelopeAndContext = (body: string): string =>
  body
    .replace(/^Sender \(untrusted metadata\):\n```json[\s\S]*?\n```(?:\s*\n)*/, "")
    .replace(/## Current Mode: Hybrid\n(?:[^\n]+\n?)*/, "")
    .replace(/^\s*\[[^\]]*\d{4}-\d{2}-\d{2}[^\]]*\] ?/, "")
    .trim();

// Two rows the engine REALLY wrote, verbatim off a temporary gateway's transcript on
// 2026-12-25: the cron reminder turn of a session cron job, and the evolution-signal turn a
// 3-tool-call turn raised. Both carry the per-turn mode section AHEAD of the prompt (so the
// opener is not on the body's first line), both end on the appended current-time line, the
// bare `System: ` line keeps its trailing space — and the evolution prompt came out in
// English while the Control UI was in Chinese, so the openers stay bilingual.
const REAL_CRON_REMINDER_TURN = [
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
const REAL_EVOLUTION_SIGNAL_TURN = [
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

describe("shared/system-event-turn rows the engine wrote (transcript capture 2026-12-25)", () => {
  // Stands in for a surface's own stripper taking the per-turn context — and nothing else —
  // off the body behind the event block.
  const stripModeSection = (body: string): string => {
    const lines = body.split("\n");
    if (!(lines[0] ?? "").startsWith("## Current Mode: ")) {
      return body;
    }
    let end = 1;
    while (end < lines.length && (lines[end] ?? "").trim() !== "") {
      end += 1;
    }
    while (end < lines.length && (lines[end] ?? "").trim() === "") {
      end += 1;
    }
    return lines.slice(end).join("\n");
  };
  const realRows: Record<string, string> = {
    cronReminder: REAL_CRON_REMINDER_TURN,
    evolutionSignal: REAL_EVOLUTION_SIGNAL_TURN,
  };

  it("takes the whole event block off, the bare `System: ` line included", () => {
    const { eventsBlock, body } = splitDrainedSystemEvents(REAL_EVOLUTION_SIGNAL_TURN);
    expect(eventsBlock.split("\n")).toEqual(REAL_EVOLUTION_SIGNAL_TURN.split("\n").slice(0, 6));
    expect(body.split("\n")[0]).toBe("## Current Mode: Hybrid");
    expect(splitDrainedSystemEvents(REAL_CRON_REMINDER_TURN).eventsBlock).toBe(
      "System: [2026-12-25 13:12:29 GMT+8] 这是一条端到端验证用的临时提醒。",
    );
  });

  it.each(Object.entries(realRows))("%s shows nothing under either rule", (_, stored) => {
    // No stripper: the mode section still leads the body — only the trailing time line tells.
    expect(stripSystemEventTurn(stored)).toBe("");
    // The surface's stripper takes the mode section off — the prompt's own opener tells.
    expect(stripSystemEventTurn(stored, stripModeSection)).toBe("");
  });

  it.each(Object.entries(realRows))(
    "%s stays hidden without the appended time line: the opener does that half",
    (_, stored) => {
      const { eventsBlock, body } = splitDrainedSystemEvents(stored);
      const prompt = body
        .split("\n")
        .filter((line) => !line.startsWith("Current time: "))
        .join("\n");
      const withoutTimeLine = `${eventsBlock}\n\n${prompt}`;
      // Which rule is which: the time line gone, the mode section alone tells nothing.
      expect(stripSystemEventTurn(withoutTimeLine)).not.toBe("");
      expect(stripSystemEventTurn(withoutTimeLine, stripModeSection)).toBe("");
    },
  );
});

describe("shared/system-event-turn splitDrainedSystemEvents", () => {
  it("collects a single stamped event line", () => {
    const { eventsBlock, body } = splitDrainedSystemEvents(
      `System: ${EVENT_STAMP} [Evolution Signal] something finished`,
    );
    expect(eventsBlock).toBe(`System: ${EVENT_STAMP} [Evolution Signal] something finished`);
    expect(body).toBe("");
  });

  it("collects continuation lines and the bare System: line", () => {
    const { eventsBlock, body } = splitDrainedSystemEvents(SIGNAL_BLOCK);
    expect(eventsBlock).toBe(SIGNAL_BLOCK);
    expect(body).toBe("");
  });

  it("collects several events in one block", () => {
    const text =
      `System: ${EVENT_STAMP} exec finished: pnpm test\n` +
      `System: ${EVENT_STAMP} [Evolution Signal] 另一个信号\n` +
      "System: 第二行内容";
    const { eventsBlock, body } = splitDrainedSystemEvents(text);
    expect(eventsBlock).toBe(text);
    expect(body).toBe("");
  });

  it("collects untrusted-prefixed lines", () => {
    const text = `System (untrusted): ${EVENT_STAMP} 外部上下文`;
    const { eventsBlock, body } = splitDrainedSystemEvents(text);
    expect(eventsBlock).toBe(text);
    expect(body).toBe("");
  });

  it("ends the block at the first line that is not an event line", () => {
    const text = `${SIGNAL_BLOCK}\n\n${SENDER_BLOCK}\n\n${WORDS}`;
    const { eventsBlock, body } = splitDrainedSystemEvents(text);
    expect(eventsBlock).toBe(SIGNAL_BLOCK);
    expect(body).toBe(`${SENDER_BLOCK}\n\n${WORDS}`);
  });

  it("leaves a row that does not open with a stamped event line untouched", () => {
    for (const text of [
      // A person writing a `System:` line of their own, anywhere.
      "日志如下：\nSystem: service started\nKernel: ok",
      "System: 帮我重启一下",
      // An injected note rides ahead of the events only with an attachment or a thread
      // history; that row is left as it was (the pre-change display), not half-stripped.
      `MEDIA:./shot.png\nSystem: ${EVENT_STAMP} exec finished: pnpm build\n\n看看这张图`,
    ]) {
      expect(splitDrainedSystemEvents(text)).toEqual({ eventsBlock: "", body: text });
    }
  });

  it("passes clean text through byte-for-byte", () => {
    const text = "帮我查一下天气";
    expect(splitDrainedSystemEvents(text)).toEqual({ eventsBlock: "", body: text });
  });
});

describe("shared/system-event-turn isInternalRunPrompt", () => {
  it("judges an empty body as internal", () => {
    expect(isInternalRunPrompt("")).toBe(true);
    expect(isInternalRunPrompt("   \n  ")).toBe(true);
  });

  it("judges the real evolution prompts internal (zh + en, relay both)", () => {
    for (const locale of ["zh", "en"] as const) {
      const prompt = appendCronStyleCurrentTimeLine(
        buildEvolutionEventPrompt({ deliverToUser: true }, locale),
        {} as KaijiBotConfig,
        1_782_786_620_000,
      );
      expect(isInternalRunPrompt(prompt)).toBe(true);
    }
  });

  it("judges the silent evolution prompt internal", () => {
    expect(isInternalRunPrompt(buildEvolutionEventPrompt({ deliverToUser: false }))).toBe(true);
  });

  it("judges the real insight prompts internal (zh + en)", () => {
    for (const locale of ["zh", "en"] as const) {
      expect(isInternalRunPrompt(buildInsightEventPrompt(locale))).toBe(true);
    }
  });

  it("judges the exec prompts internal (relay both)", () => {
    expect(isInternalRunPrompt(buildExecEventPrompt({ deliverToUser: true }))).toBe(true);
    expect(isInternalRunPrompt(buildExecEventPrompt({ deliverToUser: false }))).toBe(true);
  });

  it("judges the cron prompts internal (all four shapes)", () => {
    expect(isInternalRunPrompt(buildCronEventPrompt(["记得喝水"], { deliverToUser: true }))).toBe(
      true,
    );
    expect(isInternalRunPrompt(buildCronEventPrompt(["记得喝水"], { deliverToUser: false }))).toBe(
      true,
    );
    expect(isInternalRunPrompt(buildCronEventPrompt([], { deliverToUser: true }))).toBe(true);
    expect(isInternalRunPrompt(buildCronEventPrompt([], { deliverToUser: false }))).toBe(true);
  });

  it("judges the default heartbeat prompt internal", () => {
    const hinted = appendCronStyleCurrentTimeLine(
      `${HEARTBEAT_PROMPT}\nWhen reading HEARTBEAT.md, use workspace file /ws/HEARTBEAT.md (exact case). Do not read docs/heartbeat.md.`,
      {} as KaijiBotConfig,
      1_782_786_620_000,
    );
    expect(isInternalRunPrompt(hinted)).toBe(true);
    expect(isInternalRunPrompt(HEARTBEAT_PROMPT)).toBe(true);
  });

  it("judges the periodic-tasks prompt internal", () => {
    const prompt = `${PERIODIC_TASKS_PROMPT_OPENER} (only those due based on their intervals):\n\n- 报告: 写周报\n\nAfter completing all due tasks, reply HEARTBEAT_OK.`;
    expect(isInternalRunPrompt(prompt)).toBe(true);
  });

  it("keeps the user's own words", () => {
    expect(isInternalRunPrompt("帮我看看这个报错")).toBe(false);
    expect(isInternalRunPrompt("Current time: 15:00 了，提醒我开会")).toBe(false);
  });

  it("judges a body ending on the appended Current time line internal even without a known opener", () => {
    // A config-overridden heartbeat prompt matches no opener; the appended time
    // line is what identifies it. It only ever judges a row behind an event block,
    // so a person's words reach it solely when events rode in front of them.
    expect(
      isInternalRunPrompt("自定义心跳提示词\nCurrent time: 2026/12/25 12:00 (Asia/Shanghai)"),
    ).toBe(true);
    // Mid-text mentions are not the appended line.
    expect(isInternalRunPrompt("Current time: 15:00 了，提醒我开会")).toBe(false);
  });
});

describe("shared/system-event-turn stripSystemEventTurn", () => {
  it("hides a pure heartbeat turn entirely", () => {
    const stored = `${SIGNAL_BLOCK}\n\n${buildEvolutionEventPrompt({ deliverToUser: true }, "zh")}\nCurrent time: 2026/07/03 19:50 (Asia/Shanghai)`;
    expect(stripSystemEventTurn(stored)).toBe("");
  });

  it("hides the real stored shape: events, sender envelope, per-turn context, run prompt", () => {
    const stored = [
      SIGNAL_BLOCK,
      "",
      SENDER_BLOCK,
      "",
      MODE_SECTION,
      "",
      buildEvolutionEventPrompt({ deliverToUser: true }, "zh"),
      "Current time: 2026/07/03 19:50 (Asia/Shanghai)",
    ].join("\n");
    expect(stripSystemEventTurn(stored, stripEnvelopeAndContext)).toBe("");
  });

  it("hides an events-only row", () => {
    expect(stripSystemEventTurn(SIGNAL_BLOCK)).toBe("");
  });

  it("keeps only the user's words of a mixed row, envelope and context taken off by the caller's stripper", () => {
    const stored = [
      `System: ${EVENT_STAMP} exec finished: pnpm build`,
      "",
      SENDER_BLOCK,
      "",
      MODE_SECTION,
      "",
      WORDS,
    ].join("\n");
    expect(stripSystemEventTurn(stored, stripEnvelopeAndContext)).toBe("帮我看看这个报错");
  });

  it("never touches a row without an event block, whatever it says", () => {
    for (const text of [
      "帮我查一下天气",
      // A bracketed first token a shared stripper would otherwise eat.
      "[2026-12-25 10:00] 开会提醒",
      // Words that happen to open like a run prompt, or to end on a time line.
      "Read HEARTBEAT.md if it exists 这句提示词是什么意思",
      "第一行\nCurrent time: 2026/12/25 11:00 (Asia/Shanghai)",
      // The user's own `System:` line, anywhere but a stamped block at the very top.
      "日志如下：\nSystem: service started\nKernel: ok",
    ]) {
      expect(stripSystemEventTurn(text, stripEnvelopeAndContext), text).toBe(text);
    }
  });
});

describe("shared/system-event-turn drift against the real pipeline", () => {
  it("hides a turn produced by the real drain + real prompt + real time line", async () => {
    const sessionKey = "system-event-turn.test.roundtrip";
    enqueueSystemEvent("[Evolution Signal] 测试信号", { sessionKey });
    const eventsBlock = await drainFormattedSystemEvents({
      cfg: {} as KaijiBotConfig,
      sessionKey,
      isMainSession: false,
      isNewSession: false,
    });
    expect(eventsBlock).toBeDefined();
    const prompt = appendCronStyleCurrentTimeLine(
      buildEvolutionEventPrompt({ deliverToUser: true }, "zh"),
      {} as KaijiBotConfig,
      1_782_786_620_000,
    );
    expect(stripSystemEventTurn(`${eventsBlock}\n\n${prompt}`)).toBe("");
  });

  it("matches every real prompt's first line with exactly one opener", () => {
    const firstLines = [
      buildEvolutionEventPrompt({ deliverToUser: true }, "zh"),
      buildEvolutionEventPrompt({ deliverToUser: true }, "en"),
      buildEvolutionEventPrompt({ deliverToUser: false }),
      buildInsightEventPrompt("zh"),
      buildInsightEventPrompt("en"),
      buildExecEventPrompt({ deliverToUser: true }),
      buildExecEventPrompt({ deliverToUser: false }),
      buildCronEventPrompt(["记得喝水"], { deliverToUser: true }),
      buildCronEventPrompt(["记得喝水"], { deliverToUser: false }),
      buildCronEventPrompt([], { deliverToUser: true }),
      HEARTBEAT_PROMPT,
    ].map((prompt) => prompt.split("\n", 1)[0] ?? "");
    for (const line of firstLines) {
      const matched = RUN_PROMPT_OPENERS.filter((opener) => line.startsWith(opener));
      expect(matched, `no opener matches ${JSON.stringify(line)}`).not.toHaveLength(0);
    }
  });
});

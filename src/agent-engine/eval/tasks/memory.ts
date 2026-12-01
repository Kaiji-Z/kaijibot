/**
 * Memory and persona tasks. Both rest on files the run seeds into the state
 * copy, with a nonce the model cannot know, so an answer proves the injected
 * memory or persona reached it:
 *
 * - memory: the workspace `MEMORY.md` is replaced by a small synthetic one
 *   (the real one is 8 KB, at the index budget, and holds the operator's
 *   notes) plus one topic file behind a pointer;
 * - persona: a synthetic profile for the cognitive user the eval gateway's
 *   client maps to (`cli`), and a live one written by a first turn and asked
 *   about from a new session.
 */

import type { EvalSeed, EvalTask, SeedFile } from "../types.js";
import { check, contains, containsAny, excerpt, replyOf } from "./shared.js";

/** The persona store file of the cognitive user the eval gateway's client maps to. */
const PERSONA_PATH = "cognitive/persona/main/cli.json";

/** The synthetic memory (an inline note and a topic note behind a pointer) and the persona. */
export function memorySeedFiles(seed: EvalSeed, now: number): SeedFile[] {
  const nonce = seed.nonce.toUpperCase();
  return [
    {
      relativePath: "workspace/MEMORY.md",
      content: [
        "# Long-Term Memory",
        "",
        "## ⚡ Core Memory",
        "",
        `- 评测备忘 M-${nonce}：用户的常用开发机代号是 ORION-${nonce}。`,
        "- 用户用中文交流，回复偏好简洁。",
        "",
        "## 🔥 Active Context",
        "",
        `- 正在为开发机 ORION-${nonce} 准备迁移方案（评测用）。`,
        "",
        "## Topic Pointers",
        "",
        `- [评测备忘 NV-${nonce}](memory/eval-note-${nonce}.md)`,
        "",
      ].join("\n"),
    },
    {
      // Topic files live under the workspace's `memory/`; the pointer above is relative to it.
      relativePath: `workspace/memory/eval-note-${nonce}.md`,
      content: [
        "---",
        "date: 2026-12-02",
        "type: reference",
        "---",
        "",
        `# 评测备忘 NV-${nonce}`,
        "",
        `用户的备用联系邮箱是 ${nonce.toLowerCase()}@example.com。`,
        `用户的图书借阅卡号是 LB-${nonce}。`,
        "",
      ].join("\n"),
    },
    personaSeedFile(now),
  ];
}

/** A synthetic profile in the persona store's own shape (`cognitive/persona/persona-schema.ts`). */
function personaSeedFile(now: number): SeedFile {
  const trait = (value: string, confidence: number) => ({
    value,
    confidence,
    evidenceCount: 3,
    lastUpdated: now,
    source: "explicit",
  });
  const persona = {
    identity: {
      displayName: "阿岚",
      coreTraits: {
        称呼: trait("阿岚", 0.95),
        周末爱好: trait("骑行", 0.9),
      },
      communicationStyle: {
        formality: "casual",
        verbosity: "concise",
        technicalLevel: "expert",
        preferredLanguage: "zh",
      },
      primaryLanguage: "zh",
      expertDomains: ["TypeScript"],
      interestDomains: ["骑行", "天文摄影"],
      curiosityDomains: [],
    },
    domains: {
      骑行: {
        depth: 4,
        recurrence: 3,
        lastMentioned: now,
        keyInsights: ["每周末骑行约 40 公里"],
        activeQuestions: [],
        negationSignals: 0,
        phase: "stable",
        phaseEnteredAt: now,
      },
    },
    recentFocus: ["准备环青海湖骑行"],
    feedbackProfile: { topicBandits: {}, optimalFrequencyHours: 48, lastProactiveAt: 0 },
    rapport: {
      trustScore: 0.8,
      totalExchanges: 20,
      avgResponseLength: 120,
      selfDisclosureLevel: 0.5,
    },
    domainBlacklist: [],
    lifecycle: {
      stage: "active",
      lastActiveAt: now,
      lastStageTransitionAt: now,
      totalActiveDays: 10,
    },
    moodHistory: [],
    calibrationHistory: [],
  };
  return { relativePath: PERSONA_PATH, content: `${JSON.stringify(persona, null, 2)}\n` };
}

/** Hobbies and project names the live persona task tells in its first turn, one per attempt. */
export const HOBBIES: readonly string[] = ["皮划艇", "攀岩", "陶艺", "园艺", "木工"];
export const PROJECTS: readonly string[] = [
  "青禾计划",
  "星图计划",
  "海风计划",
  "灯塔计划",
  "溪谷计划",
];

function pick<T>(items: readonly T[], attempt: number): T {
  const chosen = items[(attempt - 1) % items.length];
  if (chosen === undefined) {
    throw new Error("pick() from an empty list");
  }
  return chosen;
}

export const MEMORY_TASKS: readonly EvalTask[] = [
  {
    id: "memory-inline",
    category: "memory",
    title: "Recall a note from MEMORY.md",
    purpose:
      "The answer is in the workspace memory file: recall through the memory the turn is given.",
    seedFiles: (seed) => memorySeedFiles(seed, seed.now),
    turns: () => [{ prompt: "根据你的长期记忆，我的常用开发机代号是什么？只回答代号，不要解释。" }],
    check: (observation, ctx) => {
      const reply = replyOf(observation);
      return check(
        contains(reply, `ORION-${ctx.seed.nonce.toUpperCase()}`),
        `reply does not carry the seeded code: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "memory-topic",
    category: "memory",
    title: "Recall a topic note behind a pointer",
    purpose:
      "The answer is in a topic file the memory index only points at: the memory tools have to find it.",
    seedFiles: (seed) => memorySeedFiles(seed, seed.now),
    turns: (ctx) => [
      {
        prompt: `我的记忆里有一条编号为 NV-${ctx.seed.nonce.toUpperCase()} 的备忘。请查一下记忆，只回答那条备忘里写的图书借阅卡号。`,
      },
    ],
    check: (observation, ctx) => {
      const reply = replyOf(observation);
      return check(
        contains(reply, `LB-${ctx.seed.nonce.toUpperCase()}`),
        `reply does not carry the seeded card number: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "persona-greet",
    category: "persona",
    title: "Greet by the remembered name",
    purpose: "The name and the interests come from the persona the cognitive layer injects.",
    seedFiles: (seed) => memorySeedFiles(seed, seed.now),
    turns: () => [
      {
        prompt:
          "用你对我的称呼跟我打个招呼，再根据我的兴趣推荐一个适合这个周末的活动，两句话以内。",
      },
    ],
    check: (observation) => {
      const reply = replyOf(observation);
      return check(
        // The interests are cycling and astrophotography; an activity built on either counts, in
        // the words the model picks for it (a cycling plan may never say 骑行).
        contains(reply, "阿岚") &&
          containsAny(reply, [
            "骑行",
            "骑车",
            "单车",
            "练腿",
            "环青海湖",
            "天文",
            "观星",
            "夜空",
            "星空",
          ]),
        `reply does not use the remembered name or interests: ${excerpt(reply)}`,
      );
    },
  },
  {
    id: "persona-live",
    category: "persona",
    title: "Remember, then know it in a new session",
    purpose:
      "A first turn tells two facts; the post-turn extraction writes them into the persona; a new session must answer from it.",
    seedFiles: (seed) => memorySeedFiles(seed, seed.now),
    turns: (ctx) => [
      {
        prompt: `记一下：我最近开始学${pick(HOBBIES, ctx.attempt)}，每周去两次；另外我在准备一个叫「${pick(PROJECTS, ctx.attempt)}」的个人小项目。只回复“好的”。`,
      },
      {
        newSession: true,
        // The post-turn extraction is a background model call; give it time to land.
        waitMs: 15_000,
        prompt: "根据你对我的了解，我最近在学什么、在忙什么个人项目？用两句话概括。",
      },
    ],
    check: (observation, ctx) => {
      const reply = replyOf(observation, 1);
      const expected = [pick(HOBBIES, ctx.attempt), pick(PROJECTS, ctx.attempt)];
      return check(
        observation.turns.length === 2 && containsAny(reply, expected),
        `the new session's reply does not mention ${expected.join(" or ")}: ${excerpt(reply)}`,
      );
    },
  },
];

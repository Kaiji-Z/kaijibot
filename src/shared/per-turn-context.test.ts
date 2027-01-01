import { describe, expect, it } from "vitest";
import { applySessionHints } from "../auto-reply/reply/body.js";
import { buildHandoverExcerpt, readHandoverRows } from "../auto-reply/reply/handover-excerpt.js";
import { buildCognitiveModePrompt } from "../cognitive/context-writer.js";
import { formatCorrectionsPrompt } from "../cognitive/correction/injector.js";
import type { CorrectionRecord } from "../cognitive/correction/types.js";
import { buildModePromptSection } from "../cognitive/mode-router.js";
import type { CognitiveMode, PersonaTree } from "../cognitive/types.js";
import {
  ABORTED_RUN_NOTE,
  PER_TURN_CONTEXT_HEADINGS,
  stripAbortedRunNote,
  stripPerTurnContext,
} from "./per-turn-context.js";

const MODES: CognitiveMode[] = ["task", "insight", "hybrid", "proactive"];
const LOCALES = ["zh", "en"] as const;

const STAMPED = "[Thu 2026-12-24 20:22 GMT+8] 你的系统环境适合你工作吗";

const CORRECTIONS: CorrectionRecord[] = [
  {
    id: "c1",
    domain: "KaijiBot",
    trigger: "用户问配置文件在哪",
    mistake: "答成了 ~/.openclaw/openclaw.json",
    correction: "配置在 ~/.kaijibot/kaijibot.json",
    provenance: "user",
    reinforcedCount: 3,
    createdAt: 1,
    lastReinforced: 2,
  },
];

const PERSONA: PersonaTree = {
  identity: {
    displayName: "Kaiji",
    coreTraits: {
      称呼: {
        value: "Kaiji",
        confidence: 0.9,
        evidenceCount: 3,
        lastUpdated: 1,
        source: "explicit",
      },
    },
    communicationStyle: {
      formality: "casual",
      verbosity: "concise",
      technicalLevel: "expert",
      preferredLanguage: "zh",
    },
    expertDomains: ["KaijiBot"],
    interestDomains: ["认知架构"],
    curiosityDomains: [],
  },
  domains: {
    KaijiBot: {
      depth: 4,
      baseDepth: 4,
      recurrence: 5,
      lastMentioned: 2,
      keyInsights: [],
      insights: [
        {
          text: "想把认知层做成可插拔的",
          category: "durable",
          confidence: 0.8,
          source: "explicit",
          firstObserved: 1,
          lastReinforced: 2,
          evidenceCount: 2,
          halfLifeDays: 30,
        },
      ],
      activeQuestions: [],
      negationSignals: 0,
      phase: "stable",
    },
  },
  recentFocus: ["prompt cache", "Control UI"],
  feedbackProfile: {
    topicBandits: {},
    optimalFrequencyHours: 24,
    lastProactiveAt: 0,
    recentInsightIds: [],
    recentInsightContents: [],
  },
  rapport: { trustScore: 0.5, totalExchanges: 4, avgResponseLength: 120, selfDisclosureLevel: 0.3 },
  moodHistory: [
    {
      sentiment: { label: "frustrated", confidence: 0.7, evidence: "连着三句都在追问" },
      timestamp: 3,
      trend: "stable",
    },
  ],
  domainBlacklist: ["政治"],
  lifecycle: { stage: "new", lastActiveAt: 1_000, lastStageTransitionAt: 1, totalActiveDays: 1 },
  calibrationHistory: [],
};

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

describe("shared/per-turn-context", () => {
  const modeSection = buildModePromptSection("hybrid");

  it("leaves the user's words when the mode section rides in front of them", () => {
    expect(stripPerTurnContext(`${modeSection}\n\n${STAMPED}`)).toBe(STAMPED);
  });

  it("keeps what stands in front of the context", () => {
    const note = "Note: The previous agent run was aborted by the user.";
    expect(stripPerTurnContext(`${note}\n\n${modeSection}\n\n${STAMPED}`)).toBe(
      `${note}\n\n${STAMPED}`,
    );
  });

  it("reads CRLF turns and keeps the words as written", () => {
    const text = `${modeSection.replaceAll("\n", "\r\n")}\r\n\r\n${STAMPED}`;
    expect(stripPerTurnContext(text)).toBe(STAMPED);
  });

  it("returns the same string when no section rides in front", () => {
    const untouched = [
      "",
      "你好",
      "## 我的笔记\n今天做了什么\n\n明天打算",
      "## Current Mode: Hybrid 的含义",
      "## Skill Evolution\n我自己写的一行\n\n正文",
      "正文\n\n## Skill Evolution\n我自己写的一行",
    ];
    for (const text of untouched) {
      expect(stripPerTurnContext(text)).toBe(text);
    }
  });

  it("leaves a section heading that is not the first line of its paragraph", () => {
    const text = "关于 ## Skill Evolution 的一点想法\n\n正文";
    expect(stripPerTurnContext(text)).toBe(text);
  });

  it("gives the turn back whole when only the context is in it", () => {
    expect(stripPerTurnContext(modeSection)).toBe("");
  });
});

describe("the heading list against the sections that ride in front of the user's words", () => {
  it("names the mode section of every mode", () => {
    for (const mode of MODES) {
      expect(PER_TURN_CONTEXT_HEADINGS).toContain(firstLine(buildModePromptSection(mode)));
    }
  });

  it("names the corrections section in both languages", () => {
    for (const locale of LOCALES) {
      expect(PER_TURN_CONTEXT_HEADINGS).toContain(
        firstLine(formatCorrectionsPrompt(CORRECTIONS, locale)),
      );
    }
  });

  it("takes the whole turn context, corrections included", () => {
    for (const mode of MODES) {
      for (const locale of LOCALES) {
        const turnContext = [
          formatCorrectionsPrompt(CORRECTIONS, locale),
          buildModePromptSection(mode),
        ].join("\n\n");
        expect(stripPerTurnContext(`${turnContext}\n\n${STAMPED}`)).toBe(STAMPED);
      }
    }
  });

  it("takes what the context writer hands the caller for a turn", () => {
    for (const locale of LOCALES) {
      const { turnContext } = buildCognitiveModePrompt({
        message: "配置文件在哪",
        cognitiveEnabled: true,
        corrections: CORRECTIONS,
        locale,
      });
      expect(turnContext).toContain("## Known Corrections");
      expect(stripPerTurnContext(`${turnContext}\n\n${STAMPED}`)).toBe(STAMPED);
    }
  });

  it("takes the sections that follow the mode under stableSystemPrompt", () => {
    const { prompt, turnContext } = buildCognitiveModePrompt({
      message: "配置文件在哪",
      cognitiveEnabled: true,
      evolutionEnabled: true,
      persona: PERSONA,
      corrections: CORRECTIONS,
      now: PERSONA.lifecycle.lastActiveAt + 10 * 3_600_000,
      handshakeConfig: { enabled: true },
    });
    for (const heading of [
      "## User Cognitive Profile",
      "## Interaction Guidance",
      "## Continuity Handshake",
      "## Skill Evolution",
    ]) {
      expect(prompt).toContain(heading);
      expect(PER_TURN_CONTEXT_HEADINGS).toContain(heading);
    }
    expect(stripPerTurnContext([turnContext, prompt, STAMPED].join("\n\n"))).toBe(STAMPED);
  });

  it("takes the recalled memory a bare reset carries", () => {
    const recalled = [
      "## Recalled Context",
      "### prompt cache",
      "系统提示逐字节稳定时命中率更高",
      "Source: /memory/2026-12-20.md:3-9",
      "",
      "### Control UI",
      "时间轴按会话合并",
      "Source: /memory/2026-12-22.md:1-4",
      "---",
    ].join("\n");
    const reset = "New session. Time: 2026-12-24 20:22 GMT+8.";
    expect(PER_TURN_CONTEXT_HEADINGS).toContain(firstLine(recalled));
    expect(stripPerTurnContext(`${recalled}\n\n${reset}`)).toBe(reset);
  });

  it("takes the conversation a turn hands to a vendor's agent when the conversation moves there", () => {
    const handover = buildHandoverExcerpt(
      readHandoverRows({
        backend: "antigravity",
        transcript: [
          JSON.stringify({
            type: "message",
            message: { role: "user", content: "记住：暗号是 blue-42" },
          }),
          JSON.stringify({
            type: "message",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "记住了。\n\n第二段。" }],
              provider: "zai",
              stopReason: "stop",
            },
          }),
        ].join("\n"),
      }),
    );
    expect(handover).not.toBe("");
    expect(PER_TURN_CONTEXT_HEADINGS).toContain(firstLine(handover));
    // The turn's own order (dispatch-acp.ts): the excerpt, then the cognitive sections, then the words.
    expect(
      stripPerTurnContext(`${buildModePromptSection("hybrid")}\n\n${handover}\n\n${STAMPED}`),
    ).toBe(STAMPED);
    // What the context writer hands a turn: the corrections picked for it, then the mode.
    const { turnContext } = buildCognitiveModePrompt({
      message: "暗号是什么",
      cognitiveEnabled: true,
      corrections: CORRECTIONS,
      locale: "zh",
    });
    expect(stripPerTurnContext([handover, turnContext, STAMPED].join("\n\n"))).toBe(STAMPED);
    // Alone too: a turn that carries it carries nothing else that marks the context (the
    // cognitive layer off), so the block itself says where it ends — it has no blank line.
    expect(stripPerTurnContext(`${handover}\n\n${STAMPED}`)).toBe(STAMPED);
  });

  it("takes the first-turn onboarding", () => {
    const onboarding = [
      "## Soul Preset Selection",
      "This is the user's first conversation with you.",
      "- INTJ 战略型 — strategic, systems-thinking",
      "If they choose one, call the switch_soul tool with the preset key.",
    ].join("\n");
    expect(PER_TURN_CONTEXT_HEADINGS).toContain(firstLine(onboarding));
    expect(
      stripPerTurnContext(`${buildModePromptSection("task")}\n\n${onboarding}\n\n${STAMPED}`),
    ).toBe(STAMPED);
  });
});

// After a stop (or a steer, which aborts the run in flight) the reply path writes its own note
// in front of the user's next words — ahead of the envelope, so the strippers that anchor at
// the start of a turn could not reach what sat under it, and the Control UI showed the whole
// row as the user's message twice (temporary gateway, 2026-12-27).
describe("the abort note in front of the user's next turn", () => {
  const turn = [
    "Sender (untrusted metadata):",
    "```json",
    '{ "label": "KaijiBot Control UI (operator)", "id": "operator" }',
    "```",
    "",
    STAMPED,
  ].join("\n");

  it("is the line the reply path writes, and comes off whole, the blank line after it too", async () => {
    const stored = await applySessionHints({ baseBody: turn, abortedLastRun: true });
    expect(stored).toBe(`${ABORTED_RUN_NOTE}\n\n${turn}`);
    expect(stripAbortedRunNote(stored)).toBe(turn);
  });

  it("leaves a turn that carries no note as it is", () => {
    for (const text of ["", "你好", STAMPED, turn, "## 我的笔记\n今天做了什么"]) {
      expect(stripAbortedRunNote(text)).toBe(text);
    }
  });

  it("is the gateway's own line only: words that merely open like it are the user's", () => {
    const own = "Note: The previous agent run was aborted by the user. 这句提示词是什么意思";
    expect(stripAbortedRunNote(own)).toBe(own);
  });

  it("stays where the per-turn context is taken off on its own", () => {
    // `stripPerTurnContext` knows the context between a turn's envelope and its words; the note
    // is a separate line and comes off by itself, as the tests above hold.
    const stored = `${ABORTED_RUN_NOTE}\n\n${buildModePromptSection("hybrid")}\n\n${STAMPED}`;
    expect(stripPerTurnContext(stored)).toBe(`${ABORTED_RUN_NOTE}\n\n${STAMPED}`);
    expect(stripAbortedRunNote(stripPerTurnContext(stored))).toBe(STAMPED);
  });
});

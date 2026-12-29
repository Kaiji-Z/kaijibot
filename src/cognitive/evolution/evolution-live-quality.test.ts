/**
 * Live evolution quality test — real LLM skill draft generation.
 *
 * Run: KAIJIBOT_LIVE_TEST=1 pnpm test src/cognitive/evolution/evolution-live-quality.test.ts
 */

import { describe, it, expect } from "vitest";
import { acceptanceRecord } from "../../../test/helpers/eval/acceptance.js";
import { createLiveZaiCaller } from "../../../test/helpers/eval/live-zai.js";
import { createSupervisor } from "../../../test/helpers/eval/supervisor.js";
import { generateSkillDraftLLM, buildPrompt, validateAndRepair } from "./llm-draft-generator.js";
import type { EvolutionCandidate } from "./types.js";

// §3.2 clean-context judge wiring (VERIFICATION.md Layer 2). The judge sees ONLY
// the frozen acceptance text + the generated draft — never the code,
// candidate fixture, or prompt. Expected text frozen from docs/ACCEPTANCE.md §2;
// it lives in the acceptance dataset (test/helpers/eval/datasets/acceptance.json).
const DRAFT_CASE = acceptanceRecord("skill-evolution/draft");
const EXPECTED_SKILL_DRAFT = DRAFT_CASE.expected;

const isLive = process.env.KAIJIBOT_LIVE_TEST === "1" || process.env.LIVE === "1";
const ZAI_API_KEY = process.env.ZAI_API_KEY;

function makeComplexCandidate(): EvolutionCandidate {
  return {
    taskSummary: "归档产品评审会议纪要到飞书知识库并创建跟踪任务",
    toolCalls: [
      "feishu_vc_search",
      "feishu_vc_notes",
      "feishu_doc_fetch",
      "feishu_wiki_spaces",
      "feishu_wiki_create",
      "feishu_doc_write",
      "feishu_task_create",
    ],
    uniqueToolCount: 6,
    reasoningTurns: 8,
    durationMs: 180_000,
    domain: "feishu-meeting",
    transcript: [
      "用户: 帮我把昨天的产品评审会议纪要归档到知识库",
      "Agent: 好的，我先查找昨天的会议",
      "tool:feishu_vc_search(昨日产品评审)",
      "Agent: 找到了会议记录，正在获取纪要内容",
      "tool:feishu_vc_notes(meeting_id)",
      "Agent: 获取到纪要了，现在查找知识库空间",
      "tool:feishu_wiki_spaces()",
      "用户: 放到产品文档那个空间里",
      "Agent: 好的，在产品文档空间创建文档",
      "tool:feishu_wiki_create(space_id, 纪要标题)",
      "tool:feishu_doc_write(doc_id, 纪要内容)",
      "Agent: 纪要已归档。需要我创建跟踪任务吗？",
      "用户: 好的，把纪要里的待办创建任务",
      "tool:feishu_task_create(待办列表)",
    ].join("\n"),
    hasTrialAndError: false,
    userCorrections: 0,
  };
}

function makeTrialErrorCandidate(): EvolutionCandidate {
  return {
    taskSummary: "调试并修复RAG系统检索精度过低的问题",
    toolCalls: [
      "code_search",
      "code_read",
      "code_edit",
      "code_edit",
      "code_edit",
      "test_run",
      "test_run",
      "test_run",
      "code_read",
      "code_edit",
      "test_run",
    ],
    uniqueToolCount: 4,
    reasoningTurns: 12,
    durationMs: 300_000,
    domain: "code-debug",
    transcript: [
      "Agent: 检索精度低可能是 embedding 模型的问题",
      "tool:code_edit(embedding config)",
      "tool:test_run()",
      "Agent: 测试还是失败",
      "用户: 不对，不是embedding的问题，是chunk策略的问题",
      "Agent: 抱歉，让我重新看看chunk策略",
      "tool:code_edit(chunk strategy)",
      "tool:test_run()",
      "用户: 还是不对，你看看之前的chunk_overlap参数",
      "Agent: 我来调整 overlap 参数",
      "tool:code_edit(chunk_overlap)",
      "tool:test_run()",
      "Agent: 这次通过了",
    ].join("\n"),
    hasTrialAndError: true,
    userCorrections: 2,
  };
}

// Sent with a 4000-token cap on the answer (`max_completion_tokens`; with `max_tokens` the
// reasoning counts against the cap and the draft is cut off).
// One call, with the retries a shared rate limit needs (test/helpers/eval/live-zai.ts). The
// suite is skipped without the key, so an empty one is never sent.
const callLLM = createLiveZaiCaller(ZAI_API_KEY ?? "", {
  temperature: 0.7,
  maxCompletionTokens: 4000,
});

type DraftQualityReport = {
  name: string;
  hasValidName: boolean;
  hasDescription: boolean;
  hasTriggers: boolean;
  triggerCount: number;
  hasChineseTriggers: boolean;
  hasEnglishTriggers: boolean;
  bodyLineCount: number;
  under200Lines: boolean;
  hasFrontmatter: boolean;
  hasWorkflowSection: boolean;
  referencesRealTools: boolean;
  score: number;
};

function evaluateDraft(
  draft: { name: string; description: string; triggerPhrases: string[]; bodyMarkdown: string },
  candidate: EvolutionCandidate,
): DraftQualityReport {
  const hasValidName = /^[a-z][a-z0-9-]*$/.test(draft.name);
  const hasDescription = draft.description.length >= 10;
  const hasTriggers = draft.triggerPhrases.length >= 3;
  const hasChineseTriggers = draft.triggerPhrases.some((t) => /[\u4e00-\u9fff]/.test(t));
  const hasEnglishTriggers = draft.triggerPhrases.some((t) => /^[a-zA-Z]/.test(t));
  const bodyLines = draft.bodyMarkdown.split("\n").filter((l) => l.trim()).length;
  const under200Lines = bodyLines <= 200;
  const hasFrontmatter = draft.bodyMarkdown.includes("---");
  const hasWorkflowSection = /##\s+(Workflow|工作流|步骤|Steps)/.test(draft.bodyMarkdown);

  const toolNamesInBody = candidate.toolCalls.filter((t) =>
    draft.bodyMarkdown.toLowerCase().includes(t.toLowerCase().split("_")[0]!),
  );
  const referencesRealTools = toolNamesInBody.length > 0;

  let score = 0;
  if (hasValidName) {
    score += 2;
  }
  if (hasDescription) {
    score += 1;
  }
  if (hasTriggers) {
    score += 2;
  }
  if (hasChineseTriggers) {
    score += 1;
  }
  if (hasEnglishTriggers) {
    score += 1;
  }
  if (under200Lines) {
    score += 1;
  }
  if (hasWorkflowSection) {
    score += 1;
  }
  if (referencesRealTools) {
    score += 1;
  }

  return {
    name: draft.name,
    hasValidName,
    hasDescription,
    hasTriggers,
    triggerCount: draft.triggerPhrases.length,
    hasChineseTriggers,
    hasEnglishTriggers,
    bodyLineCount: bodyLines,
    under200Lines,
    hasFrontmatter,
    hasWorkflowSection,
    referencesRealTools,
    score,
  };
}

describe.skipIf(!isLive || !ZAI_API_KEY)("live evolution quality — real LLM skill draft", () => {
  const { supervise } = createSupervisor({ generateText: callLLM });

  it("generates a valid SKILL.md for a complex feishu task", async () => {
    const candidate = makeComplexCandidate();

    const draft = await generateSkillDraftLLM(candidate, { generateText: callLLM });

    console.log(`\n  ═══ SKILL.md Draft ═══`);
    console.log(`  Name: ${draft.name}`);
    console.log(`  Description: ${draft.description}`);
    console.log(`  Triggers (${draft.triggerPhrases.length}): ${draft.triggerPhrases.join(", ")}`);
    console.log(`  Body lines: ${draft.bodyMarkdown.split("\n").length}`);
    console.log(
      `  Body preview:\n${draft.bodyMarkdown
        .split("\n")
        .slice(0, 15)
        .map((l) => `    ${l}`)
        .join("\n")}`,
    );
    console.log(`  ═══════════════════\n`);

    const report = evaluateDraft(draft, candidate);

    console.log(`  Quality: ${report.score}/10`);
    console.log(
      `  Valid name: ${report.hasValidName} | Description: ${report.hasDescription} | Triggers: ${report.hasTriggers} (${report.triggerCount})`,
    );
    console.log(
      `  Chinese triggers: ${report.hasChineseTriggers} | English triggers: ${report.hasEnglishTriggers}`,
    );
    console.log(
      `  Under 200 lines: ${report.under200Lines} (${report.bodyLineCount}) | Workflow section: ${report.hasWorkflowSection}`,
    );
    console.log(`  References real tools: ${report.referencesRealTools}\n`);

    const supervision = await supervise({
      expected: EXPECTED_SKILL_DRAFT,
      actual: `name: ${draft.name}\ndescription: ${draft.description}\ntriggers: ${draft.triggerPhrases.join(", ")}\n\n${draft.bodyMarkdown}`,
      artifactKind: DRAFT_CASE.artifactKind,
    });
    console.log(
      `  Supervisor: ${supervision.passed ? "PASS" : "FAIL"} (mean ${supervision.mean.toFixed(2)})`,
    );
    if (supervision.deductions.length > 0) {
      console.log(`  Supervisor deductions: ${supervision.deductions.join("; ")}`);
    }
    expect(
      supervision.passed,
      `supervisor rejected draft: ${supervision.deductions.join("; ")}`,
    ).toBe(true);

    expect(draft.name).toBeTruthy();
    expect(draft.description.length).toBeGreaterThan(5);
    expect(draft.triggerPhrases.length).toBeGreaterThanOrEqual(3);
    expect(report.score).toBeGreaterThanOrEqual(6);
  }, 180_000);

  it("generates a valid SKILL.md for a trial-and-error debug task", async () => {
    const candidate = makeTrialErrorCandidate();

    const draft = await generateSkillDraftLLM(candidate, { generateText: callLLM });

    console.log(`\n  ═══ SKILL.md Draft (Trial-Error) ═══`);
    console.log(`  Name: ${draft.name}`);
    console.log(`  Description: ${draft.description}`);
    console.log(`  Triggers: ${draft.triggerPhrases.join(", ")}`);
    console.log(`  ═══════════════════\n`);

    const report = evaluateDraft(draft, candidate);

    const supervision = await supervise({
      expected: EXPECTED_SKILL_DRAFT,
      actual: `name: ${draft.name}\ndescription: ${draft.description}\ntriggers: ${draft.triggerPhrases.join(", ")}\n\n${draft.bodyMarkdown}`,
      artifactKind: DRAFT_CASE.artifactKind,
    });
    console.log(
      `  Supervisor: ${supervision.passed ? "PASS" : "FAIL"} (mean ${supervision.mean.toFixed(2)})`,
    );
    expect(
      supervision.passed,
      `supervisor rejected draft: ${supervision.deductions.join("; ")}`,
    ).toBe(true);

    expect(draft.name).toBeTruthy();
    expect(report.score).toBeGreaterThanOrEqual(5);
  }, 180_000);

  it("prompt contains skill-creator spec and candidate info", () => {
    const candidate = makeComplexCandidate();
    const prompt = buildPrompt(candidate);

    expect(prompt).toContain("Task to Analyze");
    expect(prompt).toContain(candidate.taskSummary);
    expect(prompt).toContain(candidate.domain);
    expect(prompt.length).toBeGreaterThan(5000);
  });

  it("validateAndRepair handles real LLM output edge cases", () => {
    const candidate = makeComplexCandidate();

    const goodOutput = [
      "---",
      "name: feishu-meeting-archive",
      'description: "归档飞书会议纪要到知识库并创建跟踪任务"',
      "---",
      "",
      "## Triggers",
      "",
      "- 归档会议纪要",
      "- archive meeting notes",
      "- 会议纪要归档到知识库",
      "- meeting archive to wiki",
      "",
      "## Workflow",
      "",
      "1. Search for the target meeting",
      "2. Extract meeting notes",
      "3. Find or create wiki space node",
      "4. Write notes to the document",
      "5. Create follow-up tasks from action items",
    ].join("\n");

    const draft = validateAndRepair(goodOutput, candidate);
    expect(draft.name).toBe("feishu-meeting-archive");
    expect(draft.triggerPhrases.length).toBeGreaterThanOrEqual(3);
    expect(draft.bodyMarkdown).toContain("Workflow");
  });

  it("3 rounds of skill generation produce distinct, valid drafts", async () => {
    const candidates: EvolutionCandidate[] = [
      makeComplexCandidate(),
      // The tools here are ones the acceptance text names (Feishu doc and task tools): the judge
      // checks that a draft references no tool that does not exist, and rejected this round
      // twice (2026-12-29, relevance 0.50) while it was a Base-to-Excel export written with
      // `feishu_base_*` and `xlsx_*` tools this product does not have.
      {
        taskSummary: "把散在一周几篇飞书文档里的待办汇总成任务清单",
        toolCalls: [
          "feishu_doc_fetch",
          "feishu_task_list",
          "feishu_task_create",
          "feishu_doc_write",
        ],
        uniqueToolCount: 4,
        reasoningTurns: 5,
        durationMs: 120_000,
        domain: "feishu-todo",
      },
      makeTrialErrorCandidate(),
    ];

    const names = new Set<string>();
    const reports: DraftQualityReport[] = [];
    const supervisions: Array<{ passed: boolean; mean: number; deductions: string[] }> = [];

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i]!;
      const draft = await generateSkillDraftLLM(candidate, { generateText: callLLM });
      names.add(draft.name);

      const report = evaluateDraft(draft, candidate);
      reports.push(report);

      const supervision = await supervise({
        expected: EXPECTED_SKILL_DRAFT,
        actual: `name: ${draft.name}\ndescription: ${draft.description}\ntriggers: ${draft.triggerPhrases.join(", ")}\n\n${draft.bodyMarkdown}`,
        artifactKind: DRAFT_CASE.artifactKind,
      });
      supervisions.push(supervision);
      expect(
        supervision.passed,
        `supervisor rejected draft "${draft.name}": ${supervision.deductions.join("; ")}`,
      ).toBe(true);

      console.log(
        `\n  [Round ${i + 1}] "${candidate.taskSummary.slice(0, 30)}..." → ${draft.name}`,
      );
      console.log(
        `  Quality: ${report.score}/10 | Triggers: ${report.triggerCount} | Lines: ${report.bodyLineCount}`,
      );
    }

    console.log(`\n  All names: ${[...names].join(", ")}`);
    console.log(`  Unique names: ${names.size}/${candidates.length}`);
    console.log(
      `  Avg quality: ${(reports.reduce((s, r) => s + r.score, 0) / reports.length).toFixed(1)}/10\n`,
    );

    expect(names.size).toBe(candidates.length);
    for (const report of reports) {
      expect(report.score).toBeGreaterThanOrEqual(5);
    }
  }, 300_000);
});

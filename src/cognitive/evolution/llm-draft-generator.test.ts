import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// A model call can fail on its own: the z.ai coding endpoint answers a burst with HTTP 429
// ("Rate limit reached for requests", code 1302; two of eight parallel calls on 2026-12-29) in a
// quarter of a second. What the generator says when it stands a draft in is collected here.
const logged = vi.hoisted(() => ({ warnings: [] as unknown[][] }));

vi.mock("../../logging/subsystem.js", () => ({
  createSubsystemLogger: () => ({
    warn: (...args: unknown[]) => void logged.warnings.push(args),
    info: () => {},
    error: () => {},
    debug: () => {},
    trace: () => {},
  }),
}));

import {
  generateSkillDraftLLM,
  buildPrompt,
  readSkillDraft,
  validateAndRepair,
  extractTaggedBlocks,
} from "./llm-draft-generator.js";
import type { LlmDraftDeps } from "./llm-draft-generator.js";
import { generateSkillDraft } from "./skill-draft-generator.js";
import type { EvolutionCandidate } from "./types.js";

function makeCandidate(overrides: Partial<EvolutionCandidate> = {}): EvolutionCandidate {
  return {
    taskSummary: "Archive old wiki pages to cold storage",
    toolCalls: ["wiki.listNodes", "wiki.moveNode", "drive.updatePermissions"],
    uniqueToolCount: 3,
    reasoningTurns: 5,
    durationMs: 45_000,
    domain: "feishu-wiki",
    ...overrides,
  };
}

function mockDeps(response: string): LlmDraftDeps {
  return { generateText: async () => response };
}

const VALID_SKILL_MD = `---
name: feishu-wiki-archive
description: "Archive inactive wiki pages to a designated archive space. Use when user asks to clean up wiki, archive old docs, or move stale content."
---
## Triggers
- 归档知识库
- archive wiki
- 清理旧文档
- move stale docs

## When to use
Use when the user wants to archive or clean up wiki content.

## Workflow
1. Identify target space
2. Find stale nodes
3. Move to archive`;

describe("buildPrompt", () => {
  it("includes skill-creator spec key phrases", () => {
    const prompt = buildPrompt(makeCandidate());
    expect(prompt).toContain("progressive disclosure");
    expect(prompt).toContain("YAML frontmatter");
    expect(prompt).toContain("degrees of freedom");
    expect(prompt).toContain("imperative");
  });

  it("includes task context", () => {
    const candidate = makeCandidate();
    const prompt = buildPrompt(candidate);
    expect(prompt).toContain(candidate.taskSummary);
    expect(prompt).toContain(candidate.domain);
    expect(prompt).toContain("wiki.listNodes");
    expect(prompt).toContain("wiki.moveNode");
    expect(prompt).toContain(String(candidate.reasoningTurns));
    expect(prompt).toContain(String(candidate.durationMs));
  });

  it("includes transcript when available", () => {
    const candidate = makeCandidate({
      transcript: "User asked to archive pages. Bot listed nodes and moved them.",
    });
    const prompt = buildPrompt(candidate);
    expect(prompt).toContain("User asked to archive pages");
    expect(prompt).toContain("### Transcript");
  });

  it("omits transcript section when not available", () => {
    const prompt = buildPrompt(makeCandidate());
    expect(prompt).not.toContain("### Transcript");
  });

  it("includes output instructions with SKILL.md format requirements", () => {
    const prompt = buildPrompt(makeCandidate());
    expect(prompt).toContain("## Output Instructions");
    expect(prompt).toContain("## Triggers");
    expect(prompt).toContain("kebab-case");
    expect(prompt).toContain("200 lines");
  });
});

describe("validateAndRepair", () => {
  it("parses well-formed SKILL.md", () => {
    const result = validateAndRepair(VALID_SKILL_MD, makeCandidate());
    expect(result.name).toBe("feishu-wiki-archive");
    expect(result.description).toContain("Archive inactive");
    expect(result.description).toContain("clean up wiki");
    expect(result.triggerPhrases).toEqual([
      "归档知识库",
      "archive wiki",
      "清理旧文档",
      "move stale docs",
    ]);
    expect(result.bodyMarkdown).toContain("## When to use");
    expect(result.bodyMarkdown).toContain("## Workflow");
  });

  it("handles markdown fences wrapping SKILL.md", () => {
    const fenced = "```markdown\n" + VALID_SKILL_MD + "\n```";
    const result = validateAndRepair(fenced, makeCandidate());
    expect(result.name).toBe("feishu-wiki-archive");
    expect(result.triggerPhrases).toHaveLength(4);
    expect(result.bodyMarkdown).toContain("## Workflow");
  });

  it("handles plain code fences wrapping SKILL.md", () => {
    const fenced = "```\n" + VALID_SKILL_MD + "\n```";
    const result = validateAndRepair(fenced, makeCandidate());
    expect(result.name).toBe("feishu-wiki-archive");
    expect(result.triggerPhrases).toHaveLength(4);
  });

  it("falls back on missing frontmatter", () => {
    const candidate = makeCandidate();
    const noFm = "## Triggers\n- something\n\n## Workflow\n1. Do it";
    const result = validateAndRepair(noFm, candidate);
    expect(result).toEqual(generateSkillDraft(candidate));
  });

  it("falls back on empty body after frontmatter", () => {
    const candidate = makeCandidate();
    const emptyBody = '---\nname: test\n\ndescription: "A test"\n---\n';
    const result = validateAndRepair(emptyBody, candidate);
    expect(result).toEqual(generateSkillDraft(candidate));
  });

  it("falls back on no trigger phrases in body", () => {
    const candidate = makeCandidate();
    const noTriggers = '---\nname: test\ndescription: "A test"\n---\n## Workflow\n1. Do it';
    const result = validateAndRepair(noTriggers, candidate);
    expect(result).toEqual(generateSkillDraft(candidate));
  });

  it("sanitizes name with special characters from frontmatter", () => {
    const skillMd =
      '---\nname: My Cool Skill!!!\ndescription: "Does things"\n---\n## Triggers\n- do stuff\n\n## Workflow\n1. Step one';
    const result = validateAndRepair(skillMd, makeCandidate());
    expect(result.name).toBe("my-cool-skill");
    expect(result.triggerPhrases).toEqual(["do stuff"]);
  });

  it("replaces a name that sanitizes to nothing instead of shipping an empty one", () => {
    // An empty name would make the writer place SKILL.md at the skills root.
    const skillMd = VALID_SKILL_MD.replace("name: feishu-wiki-archive", "name: 知识库归档");
    const result = validateAndRepair(skillMd, makeCandidate());

    expect(result.name).toBe(generateSkillDraft(makeCandidate()).name);
    expect(result.bodyMarkdown).toContain("## Workflow");
  });

  it("extracts triggers only until next heading", () => {
    const skillMd = `---
name: multi-section
description: "Multi section skill"
---
## Triggers
- trigger one
- trigger two

## When to use
- not a trigger
- also not a trigger

## Workflow
1. Do stuff`;
    const result = validateAndRepair(skillMd, makeCandidate());
    expect(result.triggerPhrases).toEqual(["trigger one", "trigger two"]);
    expect(result.bodyMarkdown).toContain("## When to use");
    expect(result.bodyMarkdown).toContain("## Workflow");
  });

  it("handles description without quotes in frontmatter", () => {
    const skillMd =
      "---\nname: test-skill\ndescription: A simple skill without quotes\n---\n## Triggers\n- test trigger\n\n## Workflow\n1. Step";
    const result = validateAndRepair(skillMd, makeCandidate());
    expect(result.description).toBe("A simple skill without quotes");
    expect(result.name).toBe("test-skill");
  });

  it.each([">-", ">+", "|-", "|+", ">", "|"])(
    "unfolds a description written as a %s block scalar",
    (marker) => {
      const skillMd = [
        "---",
        "name: meeting-archive",
        `description: ${marker}`,
        "  Archive the meeting minutes and recording to the team drive.",
        "  Use when the user asks to save a meeting.",
        "---",
        "## Triggers",
        "- archive meeting",
        "",
        "## Workflow",
        "1. Collect the minutes",
      ].join("\n");
      const result = validateAndRepair(skillMd, makeCandidate());
      expect(result.name).toBe("meeting-archive");
      expect(result.description).toBe(
        "Archive the meeting minutes and recording to the team drive. Use when the user asks to save a meeting.",
      );
    },
  );
});

// What the model writes on the live endpoint (glm-5.3-flash, temperature 0.7, 2026-12-29): nine
// of fourteen answers to one task came in the shapes below and every one of them was thrown
// away for the rule-based draft, though the text inside was complete. The embedded
// skill-creator spec shows a frontmatter inside a ```yaml fence, and the answer follows the
// picture rather than the line that asks for raw text starting with `---`.
describe("validateAndRepair on the shapes the model writes", () => {
  const BODY =
    "# Title\n\n## Triggers\n- 归档会议\n- archive meeting\n- 会议纪要归档\n\n## Workflow\n1. Find the meeting\n2. Write the notes";

  it("frontmatter in a yaml fence, without the dashes", () => {
    const draft = validateAndRepair(
      `\`\`\`yaml\nname: rag-retrieval-debug\ndescription: Debug low retrieval precision in RAG.\n\`\`\`\n\n${BODY}`,
      makeCandidate(),
    );
    expect(draft.name).toBe("rag-retrieval-debug");
    expect(draft.description).toBe("Debug low retrieval precision in RAG.");
    expect(draft.triggerPhrases).toHaveLength(3);
    expect(draft.bodyMarkdown).toContain("## Workflow");
    expect(draft.bodyMarkdown).not.toContain("```");
  });

  it("frontmatter in a yaml fence, with the dashes", () => {
    const draft = validateAndRepair(
      `\`\`\`yaml\n---\nname: rag-retrieval-debug\ndescription: Debug low retrieval precision in RAG.\n---\n\`\`\`\n\n${BODY}`,
      makeCandidate(),
    );
    expect(draft.name).toBe("rag-retrieval-debug");
    expect(draft.bodyMarkdown).toContain("## Workflow");
    expect(draft.bodyMarkdown).not.toContain("```");
  });

  it("the fence closed between the name and the description, and the triggers heading in Chinese", () => {
    const draft = validateAndRepair(
      [
        "```yaml",
        "---",
        "name: debug-rag-retrieval-precision",
        "```",
        "description: 系统化调试RAG系统检索精度过低的问题。按检索链路逐层排查。",
        "",
        "## 触发条件",
        "",
        '- "RAG检索精度太低，返回的内容不相关"',
        '- "为什么RAG系统召回的都是错误的chunk？"',
        '- "RAG answers cite wrong sources"',
        "",
        "## 排查原则",
        "",
        "按检索链路顺序逐层验证，一次只改一个变量。",
      ].join("\n"),
      makeCandidate(),
    );
    expect(draft.name).toBe("debug-rag-retrieval-precision");
    expect(draft.description).toBe("系统化调试RAG系统检索精度过低的问题。按检索链路逐层排查。");
    expect(draft.triggerPhrases).toEqual([
      '"RAG检索精度太低，返回的内容不相关"',
      '"为什么RAG系统召回的都是错误的chunk？"',
      '"RAG answers cite wrong sources"',
    ]);
    expect(draft.bodyMarkdown).toContain("## 排查原则");
    expect(draft.bodyMarkdown).not.toContain("```");
  });

  it("a four-backtick fence around the frontmatter", () => {
    const draft = validateAndRepair(
      `\`\`\`\`\n---\nname: rag-retrieval-debug\ndescription: 调试和修复 RAG 系统检索精度低的问题。\n\`\`\`\`\n\n${BODY}`,
      makeCandidate(),
    );
    expect(draft.name).toBe("rag-retrieval-debug");
    expect(draft.description).toBe("调试和修复 RAG 系统检索精度低的问题。");
    expect(draft.bodyMarkdown).toContain("## Workflow");
    expect(draft.bodyMarkdown).not.toContain("````");
  });

  it("no closing dashes: the frontmatter runs straight into the body", () => {
    const draft = validateAndRepair(
      `---\nname: debug-rag-retrieval-precision\ndescription: 系统化调试并修复RAG系统检索精度过低的问题。\n## Triggers\n- “RAG检索精度太低/不准确”\n- “retrieval precision is too low”\n- “调一下chunk_overlap参数”\n\n## Workflow\n\n### 1. 检查 embedding 配置\n\n用 code_search 定位。`,
      makeCandidate(),
    );
    expect(draft.name).toBe("debug-rag-retrieval-precision");
    expect(draft.description).toBe("系统化调试并修复RAG系统检索精度过低的问题。");
    expect(draft.triggerPhrases).toHaveLength(3);
    expect(draft.bodyMarkdown.startsWith("## Workflow")).toBe(true);
  });

  it("no description: the generated name, triggers and body are kept, the description stands in", () => {
    const candidate = makeCandidate();
    const draft = validateAndRepair(
      `\`\`\`yaml\nname: debug-rag-retrieval-accuracy\n\`\`\`\n\n${BODY}`,
      candidate,
    );
    expect(draft.name).toBe("debug-rag-retrieval-accuracy");
    expect(draft.description).toBe(generateSkillDraft(candidate).description);
    expect(draft.triggerPhrases).toHaveLength(3);
    expect(draft.bodyMarkdown).toContain("## Workflow");
  });

  it("a name written twice and no description", () => {
    const draft = validateAndRepair(
      `\`\`\`yaml\n---\nname: debug-rag-retrieval\nname: debug-rag-retrieval\n\`\`\`\n\n${BODY}`,
      makeCandidate(),
    );
    expect(draft.name).toBe("debug-rag-retrieval");
    expect(draft.triggerPhrases).toHaveLength(3);
  });

  it("several false starts, the whole one last", () => {
    const draft = validateAndRepair(
      [
        "---",
        "```yaml",
        "name: debug-rag-retrieval-precision",
        "name: debug-rag-retrieval-precision",
        "```",
        "```yaml",
        "name: debug-rag-retrieval-precision",
        "```",
        "",
        "Oops — the final answer must contain exactly one frontmatter block. Here is the correct output:",
        "",
        "---",
        "",
        "```yaml",
        "name: debug-rag-retrieval-precision",
        "description: 调试并修复RAG（检索增强生成）系统检索精度过低的问题。",
        "```",
        "",
        "## Triggers",
        '- "RAG 检索精度太低"',
        '- "retrieval accuracy is low"',
        '- "调试 RAG pipeline"',
        "",
        "## 核心原则",
        "",
        "**先定位再修改**。",
      ].join("\n"),
      makeCandidate(),
    );
    expect(draft.name).toBe("debug-rag-retrieval-precision");
    expect(draft.description).toBe("调试并修复RAG（检索增强生成）系统检索精度过低的问题。");
    expect(draft.triggerPhrases).toHaveLength(3);
    expect(draft.bodyMarkdown.startsWith("## 核心原则")).toBe(true);
  });

  it("triggers written as a numbered list", () => {
    const draft = validateAndRepair(
      `---\nname: rag-retrieval-debug\ndescription: Debug RAG retrieval.\n---\n## Triggers\n1. 检索精度低\n2. low precision\n3. 召回率低\n\n## Workflow\n1. Step`,
      makeCandidate(),
    );
    expect(draft.triggerPhrases).toEqual(["检索精度低", "low precision", "召回率低"]);
  });
});

// The nine real answers, verbatim (test-fixtures/llm-draft-answers-2026-12-29.json): the shapes
// above are written from them, these are them.
describe("the nine live answers that were thrown away on 2026-12-29", () => {
  const fixture = JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "test-fixtures", "llm-draft-answers-2026-12-29.json"),
      "utf8",
    ),
  ) as { answers: Array<{ attempt: number; content: string }> };
  const candidate = makeCandidate({
    taskSummary: "调试并修复RAG系统检索精度过低的问题",
    toolCalls: ["code_search", "code_read", "code_edit", "test_run"],
    domain: "code-debug",
  });

  it("has the nine", () => {
    expect(fixture.answers.map((answer) => answer.attempt)).toEqual([
      1, 3, 5, 6, 9, 10, 11, 13, 14,
    ]);
  });

  it.each(fixture.answers.map((answer) => [answer.attempt, answer.content] as const))(
    "answer of attempt #%i reads as the draft it holds",
    (_attempt, content) => {
      const read = readSkillDraft(content, candidate);
      expect("draft" in read, "problem" in read ? read.problem : "").toBe(true);
      if (!("draft" in read)) {
        return;
      }
      expect(read.draft.name).toMatch(/^debug-rag-retrieval|^rag-retrieval-debug/);
      expect(read.draft.description.length).toBeGreaterThan(10);
      expect(read.draft.triggerPhrases.length).toBeGreaterThanOrEqual(3);
      expect(read.draft.bodyMarkdown).toMatch(/##\s*(Workflow|工作流|排查)/);
    },
  );
});

describe("generateSkillDraftLLM", () => {
  it("returns valid SkillDraft from well-formed LLM SKILL.md response", async () => {
    const candidate = makeCandidate();
    const draft = await generateSkillDraftLLM(candidate, mockDeps(VALID_SKILL_MD));
    expect(draft.name).toBe("feishu-wiki-archive");
    expect(draft.description).toContain("Archive inactive");
    expect(draft.triggerPhrases).toHaveLength(4);
    expect(draft.bodyMarkdown).toContain("## Workflow");
  });

  it("tries once more when the model call throws, then falls back to rule-based", async () => {
    const candidate = makeCandidate();
    let calls = 0;
    const failingDeps: LlmDraftDeps = {
      wait: async () => {},
      generateText: async () => {
        calls += 1;
        throw new Error("LLM unavailable");
      },
    };
    const draft = await generateSkillDraftLLM(candidate, failingDeps);
    expect(calls).toBe(2);
    expect(draft).toEqual(generateSkillDraft(candidate));
  });

  it("falls back to rule-based on unparseable LLM response", async () => {
    const candidate = makeCandidate();
    const draft = await generateSkillDraftLLM(
      candidate,
      mockDeps("not valid skill content at all {{{"),
    );
    expect(draft).toEqual(generateSkillDraft(candidate));
  });

  it("handles markdown-fenced LLM response", async () => {
    const candidate = makeCandidate();
    const fenced = "```markdown\n" + VALID_SKILL_MD + "\n```";
    const draft = await generateSkillDraftLLM(candidate, mockDeps(fenced));
    expect(draft.name).toBe("feishu-wiki-archive");
    expect(draft.triggerPhrases).toHaveLength(4);
  });

  it("falls back when LLM returns valid markdown but no frontmatter", async () => {
    const candidate = makeCandidate();
    const noFm = "## Triggers\n- something\n\n## Workflow\n1. Do it";
    const draft = await generateSkillDraftLLM(candidate, mockDeps(noFm));
    expect(draft).toEqual(generateSkillDraft(candidate));
  });
});

describe("extractTaggedBlocks", () => {
  it("extracts python:scripts/main.py blocks into scripts map", () => {
    const body =
      "## Workflow\n\nSome text\n\n```python:scripts/main.py\nprint('hello')\n```\n\nMore text";
    const result = extractTaggedBlocks(body);
    expect(result.scripts).toEqual({ "main.py": "print('hello')" });
    expect(result.references).toBeUndefined();
    expect(result.assets).toBeUndefined();
    expect(result.body).not.toContain("```python:scripts/main.py");
    expect(result.body).toContain("Some text");
    expect(result.body).toContain("More text");
  });

  it("extracts markdown:references/api.md blocks into references map", () => {
    const body = "## Usage\n\nSee docs:\n\n```markdown:references/api.md\n# API\nGET /foo\n```\n";
    const result = extractTaggedBlocks(body);
    expect(result.references).toEqual({ "api.md": "# API\nGET /foo" });
    expect(result.scripts).toBeUndefined();
  });

  it("extracts mixed scripts + references + assets", () => {
    const body = [
      "## Workflow",
      "",
      "```python:scripts/main.py\nprint('run')\n```",
      "",
      "```markdown:references/api.md\n# API\n```",
      "",
      '```json:assets/data.json\n{"key": 1}\n```',
      "",
      "End text",
    ].join("\n");
    const result = extractTaggedBlocks(body);
    expect(result.scripts).toEqual({ "main.py": "print('run')" });
    expect(result.references).toEqual({ "api.md": "# API" });
    expect(result.assets).toEqual({ "data.json": '{"key": 1}' });
    expect(result.body).not.toContain("```python:scripts");
    expect(result.body).toContain("End text");
  });

  it("returns undefined maps when no tagged blocks present", () => {
    const body = "## Workflow\n\n1. Step one\n2. Step two\n";
    const result = extractTaggedBlocks(body);
    expect(result.scripts).toBeUndefined();
    expect(result.references).toBeUndefined();
    expect(result.assets).toBeUndefined();
    expect(result.body).toBe(body.trim());
  });

  it("cleans body of tagged blocks after extraction", () => {
    const body = "## Intro\n\n```python:scripts/run.py\nprint('x')\n```\n\n## Outro\n";
    const result = extractTaggedBlocks(body);
    expect(result.body).not.toContain("```python:scripts/run.py");
    expect(result.body).not.toContain("print('x')");
    expect(result.body).toContain("## Intro");
    expect(result.body).toContain("## Outro");
    expect(result.body.match(/\n{3,}/)).toBeNull();
  });
});

describe("a model call that fails (the live evolution suite fell back to a rule-based draft without a trace, 2026-12-29)", () => {
  const noWait = async () => {};

  it("tries once more when the first call fails quickly: a rate limit is a passing thing", async () => {
    let calls = 0;
    const waits: number[] = [];
    const draft = await generateSkillDraftLLM(makeCandidate(), {
      wait: async (ms) => {
        waits.push(ms);
      },
      generateText: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("Rate limit reached for requests");
        }
        return VALID_SKILL_MD;
      },
    });
    expect(draft.name).toBe("feishu-wiki-archive");
    expect(calls).toBe(2);
    expect(waits.length).toBe(1);
  });

  it("does not try again after a slow failure: a timeout doubled is a longer wait for the same draft", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const draft = await generateSkillDraftLLM(makeCandidate(), {
        wait: noWait,
        generateText: async () => {
          calls += 1;
          vi.setSystemTime(Date.now() + 61_000);
          throw new Error("The operation was aborted due to timeout");
        },
      });
      expect(calls).toBe(1);
      expect(draft).toEqual(generateSkillDraft(makeCandidate()));
    } finally {
      vi.useRealTimers();
    }
  });

  it("tries once more when the first answer is not a SKILL.md, and uses the second", async () => {
    let calls = 0;
    const draft = await generateSkillDraftLLM(makeCandidate(), {
      wait: noWait,
      generateText: async () => {
        calls += 1;
        return calls === 1
          ? "Here is the skill you asked for.\n\n## Workflow\n1. Do it"
          : VALID_SKILL_MD;
      },
    });
    expect(calls).toBe(2);
    expect(draft.name).toBe("feishu-wiki-archive");
  });

  it("stands the rule-based draft in when neither answer is a SKILL.md, and says what was missing", async () => {
    logged.warnings.length = 0;
    const draft = await generateSkillDraftLLM(makeCandidate(), {
      wait: noWait,
      generateText: async () => "---\nname: a-skill\n---\n## Workflow\n1. Do it",
    });
    expect(draft).toEqual(generateSkillDraft(makeCandidate()));
    const said = logged.warnings.map((args) => args.map(String).join(" ")).join("\n");
    // A missing description is filled in, so it is not what made the answer unusable — the
    // missing triggers are, and that is what the log names.
    expect(said).toContain("the answer had no Triggers section with phrases");
  });

  it("stands the rule-based draft in when the second call fails too, and says why", async () => {
    logged.warnings.length = 0;
    let calls = 0;
    const draft = await generateSkillDraftLLM(makeCandidate(), {
      wait: noWait,
      generateText: async () => {
        calls += 1;
        throw new Error("Rate limit reached for requests");
      },
    });
    expect(calls).toBe(2);
    expect(draft).toEqual(generateSkillDraft(makeCandidate()));
    const said = logged.warnings.map((args) => args.map(String).join(" ")).join("\n");
    expect(said).toContain("rule-based draft");
    expect(said).toContain("Rate limit reached for requests");
  });
});

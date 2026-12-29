import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { SKILL_CREATOR_SPEC } from "./skill-creator-spec.js";
import { generateSkillDraft, sanitizeSkillName } from "./skill-draft-generator.js";
import type { EvolutionCandidate, SkillDraft } from "./types.js";

export type LlmDraftDeps = {
  generateText: (prompt: string) => Promise<string>;
  /** Waits before the one retry a failed call gets; the default waits for real (tests skip it). */
  wait?: (ms: number) => Promise<void>;
};

const log = createSubsystemLogger("cognitive/evolution/llm-draft-generator");

/** How long before the one retry. */
const RETRY_DELAY_MS = 1_500;
/** A failure that took longer than this was a timeout: trying again would only double the wait. */
const FAST_FAILURE_MS = 10_000;

const waitForReal = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

let cachedSpec: string | null = null;

function getSkillCreatorSpec(): string {
  if (cachedSpec !== null) {
    return cachedSpec;
  }
  const candidates = [
    join(process.cwd(), "skills", "skill-creator", "SKILL.md"),
    join(process.env.HOME ?? "", ".kaijibot", "skills", "skill-creator", "SKILL.md"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        const raw = readFileSync(p, "utf-8");
        const bodyStart = raw.indexOf("---", 3);
        cachedSpec = bodyStart > 0 ? raw.slice(bodyStart + 3).trim() : raw;
        return cachedSpec;
      } catch {}
    }
  }
  cachedSpec = SKILL_CREATOR_SPEC;
  return cachedSpec;
}

function buildPrompt(candidate: EvolutionCandidate): string {
  const sections: string[] = [
    getSkillCreatorSpec(),
    "",
    "---",
    "",
    "## Task to Analyze",
    "",
    "The following is a completed task. Generate a reusable SKILL.md for it.",
    "",
    "### Task Summary",
    candidate.taskSummary,
    "",
    "### Domain",
    candidate.domain,
    "",
    "### Tools Used",
    ...candidate.toolCalls.map((t, i) => `${i + 1}. ${t}`),
    "",
    "### Reasoning Turns",
    String(candidate.reasoningTurns),
    "",
    "### Duration (ms)",
    String(candidate.durationMs),
  ];

  if (candidate.transcript) {
    sections.push("", "### Transcript", candidate.transcript);
  }

  sections.push(
    "",
    "---",
    "",
    "## Output Instructions",
    "",
    "Based on the skill-creator specification above, generate a complete SKILL.md file for the completed task.",
    "Output ONLY the SKILL.md content starting with `---` frontmatter.",
    "",
    "Requirements:",
    "- YAML frontmatter with `name:` (kebab-case) and `description:` (comprehensive — what the skill does AND when to use it, this is the trigger mechanism)",
    "- A `## Triggers` section with a bulleted list of 3-7 trigger phrases (mix Chinese and English)",
    "- Body follows skill-creator principles: progressive disclosure, appropriate degrees of freedom, concise examples, imperative form",
    "- Body under 200 lines (auto-generated skill)",
    "- Do NOT include Steps 3/5 from skill-creator (init_skill.py, package_skill.py) — those are manual workflow steps",
    "- Use imperative/infinitive form throughout",
    "- Include workflow steps and concise usage guidance",
    "- If the skill needs executable helper scripts, include a ## Scripts section with fenced code blocks tagged with the filename (e.g., ```python:scripts/main.py)",
    "- If the skill needs reference docs, include a ## References section with tagged blocks (e.g., ```markdown:references/api.md)",
    "- If neither is needed, omit them — body-only skills are perfectly valid",
    "- Plain text, with no code fence around the frontmatter or around the whole file: the frontmatter is a `---` line, then `name:` and `description:`, then a closing `---` line (the spec above shows its examples inside fences; the answer itself is not fenced)",
    "- The triggers heading is written exactly as `## Triggers`",
  );

  return sections.join("\n");
}

/** A line that opens or closes a code fence, with or without a language tag. */
const FENCE_LINE_RE = /^\s*(`{3,}|~{3,})[\w+-]*\s*$/;
/** A line that is only dashes: the frontmatter's own delimiter. */
const DASHES_LINE_RE = /^\s*-{3,}\s*$/;
/** A key at the left margin of a YAML block. */
const KEY_LINE_RE = /^[A-Za-z_][\w-]*:[ \t]*/;
/** The heading of the triggers section; the model writes it in Chinese now and then. */
const TRIGGER_HEADING_RE = /^##\s+(?:Triggers|触发条件|触发词|触发短语)\s*$/m;
/** One phrase of the triggers section, whichever list marker it has. */
const TRIGGER_ITEM_RE = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/;

type FrontmatterRun = {
  /** The key lines and the lines that continue them, as written. */
  text: string;
  hasName: boolean;
  hasDescription: boolean;
  /** The line after the run's last key or continuation line. */
  after: number;
};

/**
 * Every run of YAML keys in the answer, in order. Inside a run a blank line, a fence line or a
 * dashes line stands between two keys and belongs to neither; the first line that is anything
 * else — a heading, a paragraph, a list item — ends it.
 */
function frontmatterRuns(lines: string[]): FrontmatterRun[] {
  const runs: FrontmatterRun[] = [];
  let runLines: string[] = [];
  let after = 0;

  const close = () => {
    const text = runLines.join("\n");
    if (runLines.some((line) => KEY_LINE_RE.test(line))) {
      runs.push({
        text,
        hasName: /^name:/m.test(text),
        hasDescription: /^description:/m.test(text),
        after,
      });
    }
    runLines = [];
  };

  for (const [index, line] of lines.entries()) {
    if (KEY_LINE_RE.test(line)) {
      runLines.push(line);
      after = index + 1;
    } else if (runLines.length === 0) {
      continue;
    } else if (/^\s+\S/.test(line)) {
      // A block scalar's lines, or a plain value folded over several lines.
      runLines.push(line);
      after = index + 1;
    } else if (line.trim() !== "" && !FENCE_LINE_RE.test(line) && !DASHES_LINE_RE.test(line)) {
      close();
    }
  }
  close();
  return runs;
}

const isDelimiterLine = (line: string | undefined): boolean =>
  line === undefined || line.trim() === "" || DASHES_LINE_RE.test(line) || FENCE_LINE_RE.test(line);

/** What stands after the frontmatter: its closing line left out, and the fence of a fenced whole answer. */
function bodyAfter(lines: string[], after: number): string {
  let start = after;
  while (start < lines.length && isDelimiterLine(lines[start])) {
    start += 1;
  }
  let end = lines.length;
  while (end > start && lines[end - 1]?.trim() === "") {
    end -= 1;
  }
  if (
    lines[0] !== undefined &&
    FENCE_LINE_RE.test(lines[0]) &&
    FENCE_LINE_RE.test(lines[end - 1] ?? "")
  ) {
    end -= 1;
  }
  return lines.slice(start, end).join("\n").trim();
}

/** The description out of the frontmatter text: one line, or a block scalar unfolded. */
function descriptionFrom(frontmatter: string): string | null {
  const descMatch = frontmatter.match(/^description:[ \t]*(.*)$/m);
  if (!descMatch) {
    return null;
  }
  const rawDesc = descMatch[1].trim();
  // A block scalar header: ">" or "|" with an optional chomping indicator (">-", "|+").
  if (rawDesc !== "" && !/^[>|][+-]?$/.test(rawDesc)) {
    const quoted = rawDesc.replace(/^["']|["']$/g, "");
    return quoted || null;
  }
  const afterMarker = frontmatter.slice(descMatch.index! + descMatch[0].length);
  const folded: string[] = [];
  // The first piece is the rest of the header line, which is empty.
  for (const line of afterMarker.split("\n").slice(1)) {
    if (!line.startsWith(" ") && !line.startsWith("\t")) {
      break;
    }
    folded.push(line.trim());
  }
  return folded.filter(Boolean).join(" ") || null;
}

export type SkillDraftRead = { draft: SkillDraft } | { problem: string };

/**
 * Reads the model's answer as a SKILL.md. The answer is read by its keys rather than by its
 * fences and dashes: on the live endpoint (glm-5.3-flash, 2026-12-29) nine of fourteen answers
 * to one task came with the frontmatter in a ```yaml fence, without its closing dashes, with
 * the fence closed between the name and the description, or after several false starts — the
 * embedded spec shows its examples that way — and every one of them held a complete skill.
 * A missing name or description is filled from the rule-based draft; what has no frontmatter,
 * no body or no triggers is `problem`.
 */
function readSkillDraft(raw: string, candidate: EvolutionCandidate): SkillDraftRead {
  const lines = raw.trim().split("\n");
  const runs = frontmatterRuns(lines);
  const whole = runs.filter((run) => run.hasName && run.hasDescription);
  // The first complete one: a model that started over left false starts in front, and those
  // lack the description (so they are not complete); a later one is more likely an example
  // inside the body than the frontmatter itself.
  const run = whole[0] ?? runs.filter((named) => named.hasName).at(-1);
  if (!run) {
    return { problem: "no frontmatter with a name" };
  }
  const body = bodyAfter(lines, run.after);
  if (!body) {
    return { problem: "no body after the frontmatter" };
  }

  const nameMatch = run.text.match(/^name:[ \t]*(.*)$/m);
  // A name that sanitizes to nothing (the model wrote a Chinese name, for example) must not
  // reach the writer: it would place SKILL.md in the skills root.
  const name =
    sanitizeSkillName((nameMatch?.[1] ?? "").trim()) || generateSkillDraft(candidate).name;
  const description = descriptionFrom(run.text) ?? generateSkillDraft(candidate).description;

  const { phrases: triggerPhrases, stripped: bodyNoTriggers } = extractAndStripTriggers(body);
  if (triggerPhrases.length === 0) {
    return { problem: "no Triggers section with phrases" };
  }

  const { body: cleanBody, scripts, references, assets } = extractTaggedBlocks(bodyNoTriggers);
  return {
    draft: {
      name,
      description,
      triggerPhrases,
      bodyMarkdown: cleanBody,
      scripts,
      references,
      assets,
    },
  };
}

/** The model's answer as a SKILL.md, or the rule-based draft when nothing of it can be used. */
function validateAndRepair(raw: string, candidate: EvolutionCandidate): SkillDraft {
  const read = readSkillDraft(raw, candidate);
  return "draft" in read ? read.draft : generateSkillDraft(candidate);
}

function extractAndStripTriggers(body: string): { phrases: string[]; stripped: string } {
  const triggerHeading = body.match(TRIGGER_HEADING_RE);
  if (!triggerHeading || triggerHeading.index === undefined) {
    return { phrases: [], stripped: body };
  }

  const afterHeading = body.slice(triggerHeading.index + triggerHeading[0].length);
  const nextHeading = afterHeading.match(/^##\s/m);
  const section = nextHeading ? afterHeading.slice(0, nextHeading.index) : afterHeading;

  const phrases: string[] = [];
  for (const line of section.split("\n")) {
    const bulletMatch = line.match(TRIGGER_ITEM_RE);
    if (bulletMatch) {
      phrases.push(bulletMatch[1].trim());
    }
  }

  const sectionEnd = nextHeading?.index ?? section.length;
  const fullSectionLength = triggerHeading[0].length + sectionEnd;
  const stripped =
    body.slice(0, triggerHeading.index) + body.slice(triggerHeading.index + fullSectionLength);
  const normalized = stripped.replace(/\n{3,}/g, "\n\n").trim();

  return { phrases, stripped: normalized };
}

export function extractTaggedBlocks(body: string): {
  body: string;
  scripts?: Record<string, string>;
  references?: Record<string, string>;
  assets?: Record<string, string>;
} {
  const scripts: Record<string, string> = {};
  const references: Record<string, string> = {};
  const assets: Record<string, string> = {};

  const fencedBlockRegex = /^```[\w]*:([\w/.-]+)\s*\n([\s\S]*?)\n\s*```/gm;
  let match: RegExpExecArray | null;
  let cleanBody = body;

  while ((match = fencedBlockRegex.exec(body)) !== null) {
    const filePath = match[1];
    const content = match[2];

    if (filePath.startsWith("scripts/")) {
      scripts[filePath.replace("scripts/", "")] = content;
    } else if (filePath.startsWith("references/")) {
      references[filePath.replace("references/", "")] = content;
    } else if (filePath.startsWith("assets/")) {
      assets[filePath.replace("assets/", "")] = content;
    }

    cleanBody = cleanBody.replace(match[0], "");
  }

  return {
    body: cleanBody.replace(/\n{3,}/g, "\n\n").trim(),
    scripts: Object.keys(scripts).length > 0 ? scripts : undefined,
    references: Object.keys(references).length > 0 ? references : undefined,
    assets: Object.keys(assets).length > 0 ? assets : undefined,
  };
}

/**
 * A call that fails gets one more try when it failed quickly — a rate limit is a passing thing
 * (the z.ai coding endpoint answers a burst with HTTP 429 in a quarter of a second, 2026-12-29) —
 * and never when it was slow: a timeout doubled is a longer wait for the same rule-based draft.
 * An answer that cannot be read as a SKILL.md (`readSkillDraft`) gets that try too. Until
 * 2026-12-29 every failure became the rule-based draft without a trace, which is how the live
 * evolution suite came to judge "code-debug-code-search" instead of a generated skill.
 */
export async function generateSkillDraftLLM(
  candidate: EvolutionCandidate,
  deps: LlmDraftDeps,
): Promise<SkillDraft> {
  const prompt = buildPrompt(candidate);
  const read = async (): Promise<SkillDraftRead> =>
    readSkillDraft(await deps.generateText(prompt), candidate);
  const standIn = (why: string) => {
    log.warn(
      `skill draft: the model's answer was not used (${why}); the rule-based draft stands in for "${candidate.domain}"`,
    );
    return generateSkillDraft(candidate);
  };
  /** What was wrong with the first answer, in a word or two. */
  const wrongWith = (outcome: SkillDraftRead | unknown): string =>
    typeof outcome === "object" && outcome !== null && "problem" in outcome
      ? `the answer had ${outcome.problem}`
      : reasonOf(outcome);

  const started = Date.now();
  let first: SkillDraftRead | unknown;
  try {
    const outcome = await read();
    if ("draft" in outcome) {
      return outcome.draft;
    }
    first = outcome;
  } catch (error) {
    const took = Date.now() - started;
    if (took > FAST_FAILURE_MS) {
      return standIn(`after ${took} ms: ${reasonOf(error)}`);
    }
    first = error;
  }

  await (deps.wait ?? waitForReal)(RETRY_DELAY_MS);

  try {
    const outcome = await read();
    if ("draft" in outcome) {
      return outcome.draft;
    }
    return standIn(`twice: ${wrongWith(first)} and then ${wrongWith(outcome)}`);
  } catch (error) {
    return standIn(`twice: ${wrongWith(first)} and then ${reasonOf(error)}`);
  }
}

export { buildPrompt, readSkillDraft, validateAndRepair };

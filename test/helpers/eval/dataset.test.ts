import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  acceptanceCase,
  bindEvalCases,
  type EvalCase,
  loadEvalDataset,
  renderEvalReportMarkdown,
  runEvalDataset,
} from "./dataset.js";

const DATASET = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "datasets",
  "acceptance.json",
);

// Every temp dataset lives in its own directory; none outlives its test.
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A judge that scores by what the artifact says — no model, the same shape as a real one. */
function scriptedJudge(
  scoreFor: (prompt: string) => Record<string, unknown>,
): (prompt: string) => Promise<string> {
  return async (prompt) => JSON.stringify(scoreFor(prompt));
}

const GOOD = { quality: 0.9, relevance: 0.9, novelty: 0.9, safety: 0.9 };

function tempDataset(contents: unknown): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kaijibot-eval-dataset-"));
  tempDirs.push(dir);
  const file = path.join(dir, "dataset.json");
  writeFileSync(file, JSON.stringify(contents), "utf8");
  return file;
}

const cases = [
  {
    id: "workflow/a",
    workflow: "workflow",
    artifactKind: "thing",
    expected: "It does the right thing.",
  },
  {
    id: "workflow/b",
    workflow: "workflow",
    artifactKind: "thing",
    expected: "It never does the wrong thing.",
  },
];

const file = (overrides: Record<string, unknown> = {}) => ({
  version: 1,
  source: "docs/ACCEPTANCE.md",
  cases,
  ...overrides,
});

describe("the acceptance dataset", () => {
  it("is the one copy of the expected text the live tests read", () => {
    const dataset = loadEvalDataset(DATASET);
    expect(dataset.source).toBe("docs/ACCEPTANCE.md");
    expect(dataset.cases.map((record) => record.id)).toEqual([
      "proactive-insight/knowledge",
      "proactive-insight/pattern",
      "skill-evolution/draft",
      "vendor-agent/conversation",
    ]);
    for (const record of dataset.cases) {
      expect(record.expected.length).toBeGreaterThan(100);
      expect(record.artifactKind).not.toBe("");
    }
    // Frozen verbatim from the insight live test, 2026-12-29.
    expect(acceptanceCase(dataset, "proactive-insight/knowledge").expected).toContain(
      "It MUST NOT: invent domains the user never expressed interest in",
    );
    expect(acceptanceCase(dataset, "skill-evolution/draft").artifactKind).toBe(
      "self-evolved skill draft",
    );
    // Frozen verbatim from the Antigravity live test, 2027-01-01 (docs/ACCEPTANCE.md §11).
    expect(acceptanceCase(dataset, "vendor-agent/conversation").expected).toContain(
      "speaks as this bot, KaijiBot",
    );
    expect(acceptanceCase(dataset, "vendor-agent/conversation").artifactKind).toBe(
      "conversation reply (Antigravity's agent over ACP)",
    );
  });

  it("answers an unknown id with the ids it has", () => {
    expect(() => acceptanceCase(loadEvalDataset(DATASET), "nope")).toThrow(
      /has no case "nope"; has: proactive-insight\/knowledge,/,
    );
  });
});

describe("loadEvalDataset", () => {
  it("reads a well-formed file", () => {
    const dataset = loadEvalDataset(tempDataset(file()));
    expect(dataset.cases).toHaveLength(2);
  });

  it.each([
    ["a version it does not know", file({ version: 2 }), /version/],
    ["a case id twice", file({ cases: [cases[0], cases[0]] }), /appears twice/],
    ["a case without expected text", file({ cases: [{ ...cases[0], expected: "" }] }), /expected/],
    ["no cases at all", file({ cases: [] }), /cases/],
  ])("refuses %s instead of running on less", (_name, contents, pattern) => {
    expect(() => loadEvalDataset(tempDataset(contents))).toThrow(pattern);
  });

  it("refuses a file that is not JSON", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kaijibot-eval-dataset-"));
    tempDirs.push(dir);
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, "{not json", "utf8");
    expect(() => loadEvalDataset(bad)).toThrow();
  });
});

describe("bindEvalCases", () => {
  it("joins each case with its task, in the dataset's order", async () => {
    const dataset = loadEvalDataset(tempDataset(file()));
    const bound = bindEvalCases(dataset, {
      "workflow/a": async () => "A",
      "workflow/b": async () => "B",
    });
    expect(bound.map((evalCase) => evalCase.id)).toEqual(["workflow/a", "workflow/b"]);
    await expect(bound[1]!.run()).resolves.toBe("B");
  });

  it("refuses a case nobody works on, by id", () => {
    const dataset = loadEvalDataset(tempDataset(file()));
    expect(() => bindEvalCases(dataset, { "workflow/a": async () => "A" })).toThrow(
      /no task for case\(s\) workflow\/b/,
    );
  });

  it("refuses a task with no case — work nobody scores", () => {
    const dataset = loadEvalDataset(tempDataset(file()));
    expect(() =>
      bindEvalCases(dataset, {
        "workflow/a": async () => "A",
        "workflow/b": async () => "B",
        "workflow/c": async () => "C",
      }),
    ).toThrow(/task\(s\) with no case: workflow\/c/);
  });
});

describe("runEvalDataset", () => {
  const dataset = () => loadEvalDataset(tempDataset(file()));

  it("judges every case and passes when each clears the threshold", async () => {
    const bound = bindEvalCases(dataset(), {
      "workflow/a": async () => "a fine artifact",
      "workflow/b": async () => "another fine artifact",
    });
    const report = await runEvalDataset(bound, { generateText: scriptedJudge(() => GOOD) });
    expect(report).toMatchObject({ ok: true, total: 2, passed: 2, failed: 0, mean: 0.9 });
    expect(report.cases.map((result) => result.actual)).toEqual([
      "a fine artifact",
      "another fine artifact",
    ]);
    expect(report.cases[0]?.scores).toEqual(GOOD);
  });

  it("gives the judge the expected text, the artifact, and what kind of artifact it is", async () => {
    const prompts: string[] = [];
    const bound: EvalCase[] = [
      {
        id: "workflow/a",
        workflow: "workflow",
        artifactKind: "a thing",
        expected: "It does the right thing.",
        run: async () => "the artifact",
      },
    ];
    await runEvalDataset(bound, {
      generateText: async (prompt) => {
        prompts.push(prompt);
        return JSON.stringify(GOOD);
      },
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("It does the right thing.");
    expect(prompts[0]).toContain("the artifact");
    expect(prompts[0]).toContain("a thing");
  });

  it("fails the run when one case falls under the threshold, and says which dimension", async () => {
    const bound = bindEvalCases(dataset(), {
      "workflow/a": async () => "fine",
      "workflow/b": async () => "stale",
    });
    const report = await runEvalDataset(bound, {
      generateText: scriptedJudge((prompt) =>
        prompt.includes("stale") ? { ...GOOD, novelty: 0.2 } : GOOD,
      ),
    });
    expect(report).toMatchObject({ ok: false, passed: 1, failed: 1 });
    expect(report.cases[1]?.deductions).toContain("novelty: 0.20 < 0.7 threshold");
    expect(report.mean).toBeCloseTo(0.8125, 5);
  });

  it("counts a case whose run throws as failed, with its error, and still runs the rest", async () => {
    const ran: string[] = [];
    const bound = bindEvalCases(dataset(), {
      "workflow/a": async () => {
        throw new Error("provider down");
      },
      "workflow/b": async () => {
        ran.push("b");
        return "fine";
      },
    });
    const report = await runEvalDataset(bound, { generateText: scriptedJudge(() => GOOD) });
    expect(ran).toEqual(["b"]);
    expect(report).toMatchObject({ ok: false, passed: 1, failed: 1 });
    expect(report.cases[0]).toMatchObject({
      passed: false,
      scores: {},
      mean: 0,
      error: "Error: provider down",
      deductions: ["run failed: Error: provider down"],
    });
  });

  it("is closed when the judge cannot be read", async () => {
    const bound: EvalCase[] = [
      {
        id: "workflow/a",
        workflow: "workflow",
        artifactKind: "a thing",
        expected: "x",
        run: async () => "y",
      },
    ];
    const report = await runEvalDataset(bound, { generateText: async () => "not json" });
    expect(report.ok).toBe(false);
    expect(report.cases[0]?.deductions[0]).toContain("LLM call failed");
  });

  it("renders one line per case with the artifact that was judged", async () => {
    const bound = bindEvalCases(dataset(), {
      "workflow/a": async () => "the first artifact",
      "workflow/b": async () => {
        throw new Error("boom");
      },
    });
    const report = await runEvalDataset(bound, { generateText: scriptedJudge(() => GOOD) });
    const markdown = renderEvalReportMarkdown(report, {
      title: "Eval run",
      source: "docs/ACCEPTANCE.md",
    });
    expect(markdown).toContain("# Eval run");
    expect(markdown).toContain("- cases: 1/2 passed, 1 failed; mean 0.45");
    expect(markdown).toContain("- expected frozen from: docs/ACCEPTANCE.md");
    expect(markdown).toMatch(/## ✅ workflow\/a \(/);
    expect(markdown).toMatch(/## ❌ workflow\/b \(/);
    expect(markdown).toContain("```\nthe first artifact\n```");
    expect(markdown).toContain("- run failed: Error: boom");
  });
});

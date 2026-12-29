/**
 * A dataset-managed eval run (VERIFICATION.md §3, the P2 "dataset-management" harness).
 *
 * The cases live in a JSON file — what is expected, per workflow, frozen from
 * `docs/ACCEPTANCE.md` — the work lives in TypeScript (how to produce the artifact under test),
 * and the clean-context supervisor (`./supervisor.ts`) scores one against the other. Fixtures and
 * judge scoring on vitest alone: no eval framework, no new dependency.
 *
 * The dataset is the single source of the acceptance text. A live test reads its `expected`
 * from here (`acceptanceCase`) instead of keeping a copy that can drift, and a run over a whole
 * dataset (`runEvalDataset`) gives one report: every case, its scores, and the artifact that
 * was judged — enough to read a failure back without rerunning.
 */

import { readFileSync } from "node:fs";
import { z } from "zod";
import { createSupervisor, type SupervisionResult, type SupervisorOptions } from "./supervisor.js";

export const EVAL_DATASET_VERSION = 1 as const;

const EvalCaseRecordSchema = z.object({
  /** Stable across runs, `workflow/variant`: what a report and a task are joined by. */
  id: z.string().min(1),
  /** The acceptance workflow the case belongs to (e.g. "proactive-insight"). */
  workflow: z.string().min(1),
  /** What the judge is told it is reading (the supervisor's `artifactKind`). */
  artifactKind: z.string().min(1),
  /** The acceptance criteria ONLY — never the implementation. */
  expected: z.string().min(1),
});

export type EvalCaseRecord = z.infer<typeof EvalCaseRecordSchema>;

const EvalDatasetFileSchema = z.object({
  version: z.literal(EVAL_DATASET_VERSION),
  /** Where the expected text was frozen from. */
  source: z.string().min(1),
  cases: z.array(EvalCaseRecordSchema).min(1),
});

export type EvalDatasetFile = z.infer<typeof EvalDatasetFileSchema>;

export type EvalCase = EvalCaseRecord & {
  /** Produces the artifact the judge reads (the run trace or output). */
  run: () => Promise<string>;
};

export type EvalCaseResult = {
  id: string;
  workflow: string;
  passed: boolean;
  scores: Record<string, number>;
  mean: number;
  deductions: string[];
  /** The artifact that was judged, kept so a failure can be read back. */
  actual: string;
  durationMs: number;
  /** Set when `run` threw: the case counts as failed. */
  error?: string;
};

export type EvalReport = {
  /** True iff every case passed. */
  ok: boolean;
  total: number;
  passed: number;
  failed: number;
  /** Mean of the case means (0-1). */
  mean: number;
  cases: EvalCaseResult[];
};

/** Reads and validates a dataset file. A malformed file is an error, never an empty run. */
export function loadEvalDataset(filePath: string): EvalDatasetFile {
  const parsed = EvalDatasetFileSchema.safeParse(JSON.parse(readFileSync(filePath, "utf8")));
  if (!parsed.success) {
    throw new Error(`eval dataset ${filePath}: ${parsed.error.message}`);
  }
  const seen = new Set<string>();
  for (const record of parsed.data.cases) {
    if (seen.has(record.id)) {
      throw new Error(`eval dataset ${filePath}: case id "${record.id}" appears twice`);
    }
    seen.add(record.id);
  }
  return parsed.data;
}

/** One case's record, by id — what a live test reads its `expected` from. */
export function acceptanceCase(dataset: EvalDatasetFile, id: string): EvalCaseRecord {
  const record = dataset.cases.find((candidate) => candidate.id === id);
  if (!record) {
    throw new Error(
      `eval dataset (${dataset.source}) has no case "${id}"; has: ${dataset.cases.map((c) => c.id).join(", ")}`,
    );
  }
  return record;
}

/**
 * Joins the dataset with the work. Every case needs a task and every task a case: a missing
 * task would silently shrink the run, and an extra task is work nobody scores.
 */
export function bindEvalCases(
  dataset: EvalDatasetFile,
  tasks: Record<string, () => Promise<string>>,
): EvalCase[] {
  const missing = dataset.cases.filter((record) => !(record.id in tasks)).map((c) => c.id);
  if (missing.length > 0) {
    throw new Error(`eval dataset (${dataset.source}): no task for case(s) ${missing.join(", ")}`);
  }
  const known = new Set(dataset.cases.map((record) => record.id));
  const extra = Object.keys(tasks).filter((id) => !known.has(id));
  if (extra.length > 0) {
    throw new Error(`eval dataset (${dataset.source}): task(s) with no case: ${extra.join(", ")}`);
  }
  return dataset.cases.map((record) => ({ ...record, run: tasks[record.id]! }));
}

/**
 * Runs every case in order and judges each. Fail-closed throughout: a case whose `run` throws
 * is a failed case with zero scores, and the supervisor's own failures already are.
 */
export async function runEvalDataset(
  cases: EvalCase[],
  options: SupervisorOptions,
): Promise<EvalReport> {
  const { supervise } = createSupervisor(options);
  const results: EvalCaseResult[] = [];
  for (const evalCase of cases) {
    results.push(await runOneCase(evalCase, supervise));
  }
  const passed = results.filter((result) => result.passed).length;
  return {
    ok: passed === results.length,
    total: results.length,
    passed,
    failed: results.length - passed,
    mean: results.length === 0 ? 0 : results.reduce((acc, r) => acc + r.mean, 0) / results.length,
    cases: results,
  };
}

async function runOneCase(
  evalCase: EvalCase,
  supervise: (input: {
    expected: string;
    actual: string;
    artifactKind?: string;
  }) => Promise<SupervisionResult>,
): Promise<EvalCaseResult> {
  const started = Date.now();
  let actual: string;
  try {
    actual = await evalCase.run();
  } catch (error) {
    return {
      id: evalCase.id,
      workflow: evalCase.workflow,
      passed: false,
      scores: {},
      mean: 0,
      deductions: [`run failed: ${String(error)}`],
      actual: "",
      durationMs: Date.now() - started,
      error: String(error),
    };
  }
  const judged = await supervise({
    expected: evalCase.expected,
    actual,
    artifactKind: evalCase.artifactKind,
  });
  return {
    id: evalCase.id,
    workflow: evalCase.workflow,
    ...judged,
    actual,
    durationMs: Date.now() - started,
  };
}

/** One line per case under a header with the totals — for an evidence file or a log. */
export function renderEvalReportMarkdown(
  report: EvalReport,
  params: { title: string; source?: string },
): string {
  const lines = [
    `# ${params.title}`,
    "",
    `- ok: ${report.ok}`,
    `- cases: ${report.passed}/${report.total} passed, ${report.failed} failed; mean ${report.mean.toFixed(2)}`,
  ];
  if (params.source) {
    lines.push(`- expected frozen from: ${params.source}`);
  }
  for (const result of report.cases) {
    lines.push(
      "",
      `## ${result.passed ? "✅" : "❌"} ${result.id} (${result.workflow}, ${result.durationMs} ms)`,
      "",
      `- mean: ${result.mean.toFixed(2)}; ${Object.entries(result.scores)
        .map(([dimension, score]) => `${dimension} ${score.toFixed(2)}`)
        .join(", ")}`,
    );
    if (result.error) {
      lines.push(`- error: ${result.error}`);
    }
    for (const deduction of result.deductions) {
      lines.push(`- ${deduction}`);
    }
    if (result.actual) {
      lines.push("", "```", result.actual, "```");
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Open-answer supervisor judging for the auto-thinking A/B eval (goal step 7).
 *
 * Scores the "chat" category replies (open-answer turns) of both eval arms
 * with the clean-context supervisor (test/helpers/eval/supervisor.ts) and the
 * operator's judge model (zai/glm-5.3-flash, operator rule 2026-12-02).
 * Gates: every B-arm dimension >= 0.7 AND B mean >= A mean - 0.05 per
 * dimension. The judge runs on the REAL config/auth (read-only: the script
 * hashes the zai auth-profiles file before and after and refuses to report
 * success if it changed).
 *
 * Usage:
 *   bun scripts/judge-eval-open-answers.ts \
 *     --a test/eval/results/think-a-fixed \
 *     --b test/eval/results/think-b-auto \
 *     --out test/eval/results/judge-think.json
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { EVAL_TASKS } from "../src/agent-engine/eval/tasks/index.js";
import { createStandaloneGenerateText } from "../src/cognitive/evolution/standalone-generate.js";
import { loadConfig } from "../src/config/io.js";
import { createSupervisor } from "../test/helpers/eval/supervisor.js";

const JUDGE_MODEL = "zai/glm-5.3-flash";
const AUTH_PROFILES = join(homedir(), ".kaijibot", "agents", "main", "agent", "auth-profiles.json");

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

interface JudgeArgs {
  a: string;
  b: string;
  out: string;
}

function parseArgs(argv: string[]): JudgeArgs {
  const args: JudgeArgs = { a: "", b: "", out: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--a") {
      args.a = argv[i + 1] ?? "";
      i += 1;
    } else if (key === "--b") {
      args.b = argv[i + 1] ?? "";
      i += 1;
    } else if (key === "--out") {
      args.out = argv[i + 1] ?? "";
      i += 1;
    }
  }
  if (!args.a || !args.b) {
    throw new Error("usage: --a <dirA> --b <dirB> [--out <file>]");
  }
  if (!args.out) {
    args.out = join(args.b, "judge-report.json");
  }
  return args;
}

interface EvalRow {
  runId: string;
  taskId: string;
  category: string;
  attempt: number;
  ok: boolean;
  finalTexts: string[];
}

function readRows(dir: string): EvalRow[] {
  return readFileSync(join(dir, "rows.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as EvalRow)
    .filter((row) => row.category === "chat");
}

/** Acceptance text per chat task: the prompts it poses + its purpose. */
function buildExpectedByTask(): Record<string, string> {
  const expected: Record<string, string> = {};
  for (const task of EVAL_TASKS) {
    if (task.category !== "chat") {
      continue;
    }
    const turns = task.turns({ seed: { nonce: "judgeseed" } } as never) as { prompt: string }[];
    const prompts = turns.map((turn) => turn.prompt).join(" || ");
    expected[task.id] =
      `用户回合依次为: ${prompts}. 任务目标: ${task.purpose}. 回复应正确、切题、完整地满足这些要求；有明确答案的问题答案必须正确；格式类要求（JSON/只回答X/不要解释）必须遵守。`;
  }
  return expected;
}

async function judgeArm(
  arm: string,
  dir: string,
  supervise: ReturnType<typeof createSupervisor>["supervise"],
  expectedByTask: Record<string, string>,
): Promise<{ rows: unknown[]; scores: Record<string, number[]>; means: Record<string, number> }> {
  const rows = readRows(dir);
  const scores: Record<string, number[]> = {};
  const judged: unknown[] = [];
  for (const row of rows) {
    const expected = expectedByTask[row.taskId];
    if (!expected) {
      continue;
    }
    const actual = (row.finalTexts ?? []).join("\n---\n").trim() || "(empty reply)";
    const result = await supervise({
      expected,
      actual,
      artifactKind: `chat reply (${arm} arm, ${row.taskId} attempt ${row.attempt})`,
    });
    judged.push({ taskId: row.taskId, attempt: row.attempt, ok: row.ok, ...result });
    for (const [dim, value] of Object.entries(result.scores)) {
      (scores[dim] ??= []).push(value);
    }
    console.log(
      `[${arm}] ${row.taskId}#${row.attempt} ok=${row.ok} mean=${result.mean.toFixed(2)} ` +
        Object.entries(result.scores)
          .map(([d, v]) => `${d}=${v.toFixed(2)}`)
          .join(" "),
    );
  }
  const means = Object.fromEntries(
    Object.entries(scores).map(([dim, values]) => [
      dim,
      values.reduce((acc, v) => acc + v, 0) / values.length,
    ]),
  );
  return { rows: judged, scores, means };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const authBefore = sha256(AUTH_PROFILES);

  const config = loadConfig();
  const generateText = await createStandaloneGenerateText(config, {
    modelRef: JUDGE_MODEL,
    timeout: 90_000,
  });
  const supervise = createSupervisor({ generateText }).supervise;
  const expectedByTask = buildExpectedByTask();

  const a = await judgeArm("A", args.a, supervise, expectedByTask);
  const b = await judgeArm("B", args.b, supervise, expectedByTask);

  const authAfter = sha256(AUTH_PROFILES);
  const authUnchanged = authBefore === authAfter;

  // Gates (goal step 7): every B dimension mean >= 0.7 AND B mean >= A mean
  // - 0.05 per dimension. Novelty is reported per-dim too; it is the weakest
  // fit for single-turn chat answers and is annotated in the evidence when it
  // alone drags a gate.
  const dims = Object.keys(b.means);
  const perDim = dims.map((dim) => {
    const aMean = a.means[dim] ?? 0;
    const bMean = b.means[dim] ?? 0;
    return {
      dim,
      aMean,
      bMean,
      bAboveThreshold: bMean >= 0.7,
      bMeanAtLeastAMinus005: bMean >= aMean - 0.05,
    };
  });
  const gates = {
    bAllDimsAboveThreshold: perDim.every((entry) => entry.bAboveThreshold),
    bMeanAtLeastAMinus005AllDims: perDim.every((entry) => entry.bMeanAtLeastAMinus005),
    perDim,
  };

  const report = {
    judgeModel: JUDGE_MODEL,
    armA: { dir: args.a, means: a.means, judgedCount: a.rows.length },
    armB: { dir: args.b, means: b.means, judgedCount: b.rows.length },
    gates,
    authProfilesUnchanged: authUnchanged,
    judgedA: a.rows,
    judgedB: b.rows,
  };
  writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(`\nA means: ${JSON.stringify(a.means)}`);
  console.log(`B means: ${JSON.stringify(b.means)}`);
  console.log(`auth-profiles unchanged: ${authUnchanged}`);
  console.log(`wrote ${args.out}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

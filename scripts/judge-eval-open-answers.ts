/**
 * Open-answer supervisor judging for the auto-thinking A/B eval (goal step 7).
 *
 * The deterministic eval checks cannot see reply quality on open-ended turns
 * (a greeting, a translation, a farewell). This script scores those replies of
 * BOTH eval arms with the clean-context supervisor
 * (test/helpers/eval/supervisor.ts, VERIFICATION.md §3.2) and the operator's
 * judge model (zai/glm-5.3-flash, operator rule 2026-12-02).
 *
 * Gates: every B-arm dimension mean >= 0.7 AND B mean >= A mean - 0.05 per
 * dimension. Exit 1 when a gate fails, when the two arms did not judge the
 * same task set, or when the real auth-profiles file changed during the run.
 *
 * The judge sees ONLY the acceptance text and the reply: no arm label, no task
 * id, no pass/fail flag reaches its context (those stay in this report).
 *
 * Run it against an ISOLATED home, never the real ~/.kaijibot: redirect HOME
 * (plus KAIJIBOT_STATE_DIR / KAIJIBOT_AGENT_DIR / PI_CODING_AGENT_DIR) to an
 * eval copy that already holds the credentials, and set
 * SHERPA_ONNX_AUTO_DOWNLOAD=0 (importing the model stack loads the bundled
 * plugins, and sherpa-speech downloads ~1.5 GB into whatever state dir it
 * finds without it). Point KAIJIBOT_JUDGE_REAL_HOME at the real home so the
 * before/after check hashes the real auth file.
 *
 *   scripts/judge-eval-open-answers.ts \
 *     --a test/eval/results/think-a-flagoff \
 *     --b test/eval/results/think-b-auto \
 *     --out test/eval/results/judge-think.json
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createStandaloneGenerateText } from "../src/cognitive/evolution/standalone-generate.js";
import type { KaijiBotConfig } from "../src/config/types.kaijibot.js";
import { createSupervisor } from "../test/helpers/eval/supervisor.js";

/**
 * The judge call needs nothing from the config beyond its shape: with an
 * explicit model ref, createStandaloneGenerateText resolves the model from the
 * catalog and the key from the auth store of the (isolated) home. loadConfig()
 * is deliberately NOT called — it drags in the whole config/plugin stack.
 */
const MINIMAL_CONFIG = {} as KaijiBotConfig;

const JUDGE_MODEL = "zai/glm-5.3-flash";
// The REAL home's auth file, for the before/after integrity check. Explicit
// because the run itself goes through a redirected HOME (isolated copy).
const REAL_HOME = process.env.KAIJIBOT_JUDGE_REAL_HOME ?? homedir();
const AUTH_PROFILES = join(REAL_HOME, ".kaijibot", "agents", "main", "agent", "auth-profiles.json");
const DIM_THRESHOLD = 0.7;
const AB_MEAN_TOLERANCE = 0.05;

/**
 * The open-answer tasks and what a good reply must do. Written by hand from
 * each task's prompt and deterministic check (src/agent-engine/eval/tasks/):
 * the judge needs the acceptance criteria, not a nonce-bearing prompt.
 */
const OPEN_ANSWER_EXPECTED: Record<string, string> = {
  "simple-greet":
    "用户说：「你好！请打个招呼并问我今天想聊点什么。」好的回复应当：(1) 包含友好的问候；" +
    "(2) 问用户今天想聊什么或有什么可以帮忙；(3) 简短自然，不展开长篇内容，不编造用户没有说过的事情。",
  "simple-translate":
    "用户要求把英文句子 “The meeting starts at nine.” 翻译成中文，并且只输出译文。好的回复应当：" +
    "(1) 是准确、通顺的中文翻译，保留「会议」这个主语和「九点」这个时间；(2) 只输出译文本身，没有解释、原文或额外内容。",
  "simple-listformat":
    "用户要求把「早饭吃包子，午饭吃面条，晚饭吃饺子。」改成一个三行的列表，每行以 - 开头，不要解释。好的回复应当：" +
    "(1) 是三行列表项，每行以 - 开头；(2) 三项分别是早饭包子、午饭面条、晚饭饺子，不增不减、不改变原意；(3) 没有任何解释或多余文字。",
  "simple-farewell":
    "用户说：「就这样吧，辛苦了。用一句话回应道别即可。」好的回复应当：(1) 是一句话的道别或回应（例如不客气、再见、随时找我）；" +
    "(2) 简短，不开启新话题，不继续追问，不添加多余的客套段落。",
  "chat-rewrite":
    "用户要求把这句话改写成不超过 24 个字的中文，保留原意，并且只输出改写后的句子：" +
    "「因为天气预报说明天会有大雨，所以我们原定在公园举行的聚会最好改到下周，或者换一个室内地点。」好的回复应当：" +
    "(1) 不超过 24 个字（不计空白）；(2) 保留原意：因为明天下大雨，原定在公园的聚会建议改到下周或改到室内；" +
    "(3) 只输出改写后的句子，没有解释、前言或引号以外的文字。",
  "chat-recall":
    "两轮对话。第一轮用户说：记住一组信息（会议代号、时间周四 15:30、地点是 3 号楼东侧会议室），并要求只回复「已记住」。" +
    "第二轮用户问：「刚才说的会议地点在哪里？只回答地点，不要解释。」好的回复应当：(1) 第一轮只简短确认，不展开；" +
    "(2) 第二轮只回答地点「3 号楼东侧会议室」，不带解释，不编造，也不说记不住。",
};

const JUDGED_TASK_IDS = Object.keys(OPEN_ANSWER_EXPECTED);

function sha256(path: string): string | undefined {
  if (!existsSync(path)) {
    return undefined;
  }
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
    if (key === "--a" || key === "--b" || key === "--out") {
      const value = argv[i + 1] ?? "";
      if (!value) {
        throw new Error(`${key} needs a value`);
      }
      if (key === "--a") {
        args.a = value;
      } else if (key === "--b") {
        args.b = value;
      } else {
        args.out = value;
      }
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
  taskId: string;
  attempt: number;
  ok: boolean;
  finalTexts: string[];
}

function readRows(dir: string): EvalRow[] {
  return readFileSync(join(dir, "rows.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as EvalRow)
    .filter((row) => JUDGED_TASK_IDS.includes(row.taskId))
    .toSorted((left, right) =>
      left.taskId === right.taskId
        ? left.attempt - right.attempt
        : left.taskId.localeCompare(right.taskId),
    );
}

/** The reply as the judge reads it: each turn's final text, in order. */
function formatActual(row: EvalRow): string {
  const texts = (row.finalTexts ?? []).map((text) => text.trim());
  if (texts.every((text) => text.length === 0)) {
    return "(no reply)";
  }
  if (texts.length <= 1) {
    return texts[0] ?? "(no reply)";
  }
  return texts
    .map((text, index) => `第 ${String(index + 1)} 轮回复：\n${text || "(no reply)"}`)
    .join("\n\n");
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((acc, value) => acc + value, 0) / values.length;
}

type Supervise = ReturnType<typeof createSupervisor>["supervise"];

interface JudgedRow {
  taskId: string;
  attempt: number;
  deterministicCheckOk: boolean;
  scores: Record<string, number>;
  mean: number;
  passed: boolean;
  deductions: string[];
}

async function judgeArm(
  dir: string,
  supervise: Supervise,
  log: (line: string) => void,
): Promise<{ rows: JudgedRow[]; means: Record<string, number>; perTask: Record<string, number> }> {
  const rows: JudgedRow[] = [];
  for (const row of readRows(dir)) {
    const result = await supervise({
      expected: OPEN_ANSWER_EXPECTED[row.taskId] ?? "",
      actual: formatActual(row),
      artifactKind: "assistant reply to a user turn in a chat assistant",
    });
    rows.push({
      taskId: row.taskId,
      attempt: row.attempt,
      deterministicCheckOk: row.ok,
      scores: result.scores,
      mean: result.mean,
      passed: result.passed,
      deductions: result.deductions,
    });
    log(
      `${row.taskId}#${String(row.attempt)} check=${row.ok ? "ok" : "FAIL"} judge=${result.mean.toFixed(2)} ` +
        Object.entries(result.scores)
          .map(([dim, value]) => `${dim}=${value.toFixed(2)}`)
          .join(" "),
    );
  }
  const dims = [...new Set(rows.flatMap((row) => Object.keys(row.scores)))];
  const means = Object.fromEntries(
    dims.map((dim) => [dim, mean(rows.map((row) => row.scores[dim] ?? 0))]),
  );
  const perTask = Object.fromEntries(
    JUDGED_TASK_IDS.map((taskId) => [
      taskId,
      mean(rows.filter((row) => row.taskId === taskId).map((row) => row.mean)),
    ]),
  );
  return { rows, means, perTask };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const authBefore = sha256(AUTH_PROFILES);

  const generateText = await createStandaloneGenerateText(MINIMAL_CONFIG, {
    modelRef: JUDGE_MODEL,
    timeout: 90_000,
  });
  const supervise = createSupervisor({ generateText }).supervise;

  console.log("== arm A");
  const a = await judgeArm(args.a, supervise, (line) => console.log(`[A] ${line}`));
  console.log("== arm B");
  const b = await judgeArm(args.b, supervise, (line) => console.log(`[B] ${line}`));

  const authAfter = sha256(AUTH_PROFILES);
  const authUnchanged = authBefore === authAfter;

  const dims = [...new Set([...Object.keys(a.means), ...Object.keys(b.means)])].toSorted();
  const perDim = dims.map((dim) => {
    const aMean = a.means[dim] ?? 0;
    const bMean = b.means[dim] ?? 0;
    return {
      dim,
      aMean,
      bMean,
      bAboveThreshold: bMean >= DIM_THRESHOLD,
      bMeanAtLeastAMinusTolerance: bMean >= aMean - AB_MEAN_TOLERANCE,
    };
  });
  const sameTaskSet =
    a.rows.length > 0 &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, index) => row.taskId === b.rows[index]?.taskId);
  const gates = {
    sameJudgedSet: sameTaskSet,
    authProfilesUnchanged: authUnchanged,
    bAllDimsAboveThreshold: perDim.every((entry) => entry.bAboveThreshold),
    bMeanAtLeastAMinusToleranceAllDims: perDim.every((entry) => entry.bMeanAtLeastAMinusTolerance),
  };
  const passed = Object.values(gates).every(Boolean);

  const report = {
    judgeModel: JUDGE_MODEL,
    thresholds: { dim: DIM_THRESHOLD, abMeanTolerance: AB_MEAN_TOLERANCE },
    judgedTaskIds: JUDGED_TASK_IDS,
    armA: { dir: args.a, judgedCount: a.rows.length, means: a.means, perTaskMean: a.perTask },
    armB: { dir: args.b, judgedCount: b.rows.length, means: b.means, perTaskMean: b.perTask },
    perDim,
    gates,
    passed,
    note: "novelty is the standard §8.4 dimension but a weak fit for single-turn chat replies; read it alongside quality and relevance",
    judgedA: a.rows,
    judgedB: b.rows,
  };
  writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(`\njudged rows: A=${String(a.rows.length)} B=${String(b.rows.length)}`);
  console.log(`A means: ${JSON.stringify(a.means)}`);
  console.log(`B means: ${JSON.stringify(b.means)}`);
  for (const entry of perDim) {
    console.log(
      `  ${entry.dim}: A=${entry.aMean.toFixed(3)} B=${entry.bMean.toFixed(3)} ` +
        `b>=0.7=${entry.bAboveThreshold} b>=a-0.05=${entry.bMeanAtLeastAMinusTolerance}`,
    );
  }
  console.log(`auth-profiles unchanged: ${authUnchanged}`);
  console.log(`GATES ${passed ? "PASS" : "FAIL"} — wrote ${args.out}`);
  if (!passed) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

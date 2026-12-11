/**
 * Eval runner. Run through the repo script after `pnpm build`:
 *
 *   node scripts/agent-eval.mjs --list
 *   node scripts/agent-eval.mjs --k 3 --label baseline
 *   node scripts/agent-eval.mjs --k 3 --label final --compare baseline
 *   node scripts/agent-eval.mjs --label smoke --k 1 --filter chat,web-npm-version
 *
 * One label is one run: a fresh copy of the state directory under
 * ~/.cache/kaijibot-eval/<label>, one gateway on it, every selected task k
 * times (each attempt from a new session), one real model call at a time. The
 * gateway token is generated here and never printed; API keys are whatever the
 * copy already holds.
 *
 * Isolation is proved, not assumed: the gateway's ports and open files
 * (`ab/isolation.ts`) before and after, no path or session key under the real
 * state directory carrying the run id, and no refusal from the write tripwire
 * in the gateway log. The runner itself runs with the tripwire installed.
 *
 * Results go to test/eval/results/<label>/ (not committed): rows.jsonl as
 * attempts complete, then report.json and report.md. With --compare, the
 * report sets the run against an earlier label and prints the deltas. The
 * command line is documented in `args.ts`.
 */

import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connectGateway, type GatewayConnection } from "../ab/gateway.js";
import { assertIsolated, countInFile, countNamedUnder } from "../ab/isolation.js";
import { pinProcessStateDir } from "../ab/setup.js";
import { type Args, DIRECT_HOSTS_ENV, parseArgs, readDirectHosts } from "./args.js";
import {
  readCacheTrace,
  requestsBySession,
  stabilityOfAttempt,
  summarizeCache,
} from "./cache-stability.js";
import { buildComparison, renderComparison } from "./compare.js";
import { CACHE_TRACE_FILE, startEvalGateway, type EvalGateway } from "./gateway.js";
import { load1, playAttempt, playTurn, rowLine, sleep } from "./play.js";
import {
  type AttemptRow,
  type RunReport,
  fixedOverheadOf,
  renderReport,
  summarizeTask,
} from "./report.js";
import { DEFAULT_EVAL_ROOT, EVAL_PORT, resolveEvalHome, setupEvalCopy } from "./setup.js";
import { EVAL_TASKS, seedFilesFor, selectTasks } from "./tasks/index.js";
import { TRIPWIRE_MARKER, installWriteTripwire } from "./tripwire.js";
import type { EvalSeed, EvalTask } from "./types.js";

const ATTEMPT_PAUSE_MS = 3000;
/**
 * Production's ports: gateway 18789, bridge 18790, browser control 18791 and
 * the CDP range that starts nine above it.
 */
const FORBIDDEN_PORTS = [
  18789,
  18790,
  18791,
  ...Array.from({ length: 100 }, (_, index) => 18800 + index),
];

function log(line: string): void {
  process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(`${name} must be set`);
  }
  return value;
}

function listTasks(): void {
  for (const task of EVAL_TASKS) {
    process.stdout.write(`${task.id.padEnd(20)} ${task.category.padEnd(10)} ${task.title}\n`);
  }
}

function repoState(repoRoot: string): RunReport["repo"] {
  const head = execSync("git rev-parse --short=10 HEAD", {
    cwd: repoRoot,
    encoding: "utf8",
  }).trim();
  const status = execSync("git status --porcelain", { cwd: repoRoot, encoding: "utf8" });
  const dirty = status
    .split("\n")
    .some((line) => line !== "" && !line.slice(3).startsWith(".goal/"));
  return {
    head,
    dirty,
    distMtime: fs.statSync(path.join(repoRoot, "dist", "entry.js")).mtime.toISOString(),
  };
}

/**
 * Throws when the gateway listens on a production port, holds the real state
 * directory open, or left the run id under it. Runs while the gateway is up.
 */
function assertIsolatedAfter(params: {
  gateway: EvalGateway;
  realStateDir: string;
  runId: string;
}): { ports: number[] } {
  const report = assertIsolated({
    gateways: [{ name: "eval", pid: params.gateway.pid }],
    realStateDir: params.realStateDir,
    forbiddenPorts: FORBIDDEN_PORTS,
  });
  const traces = countNamedUnder(params.realStateDir, params.runId);
  const store = path.join(params.realStateDir, "agents", "main", "sessions", "sessions.json");
  const storeHits = fs.existsSync(store) ? countInFile(store, params.runId) : 0;
  if (traces !== 0 || storeHits !== 0) {
    throw new Error(
      `isolation violated: ${String(traces)} path(s) and ${String(storeHits)} session key(s) under the real state directory carry the run id`,
    );
  }
  return { ports: report.ports["eval"] ?? [] };
}

type RunScope = {
  args: Args;
  repoRoot: string;
  realHome: string;
  realStateDir: string;
  tasks: readonly EvalTask[];
  evalHome: string;
  resultsDir: string;
  rowsPath: string;
  baselineReportPath: string;
};

async function runAll(scope: RunScope): Promise<void> {
  const { args, repoRoot, realHome, realStateDir, tasks } = scope;
  if (!fs.existsSync(path.join(repoRoot, "dist", "entry.js"))) {
    throw new Error("dist/entry.js is missing; run pnpm build first");
  }
  const nonce = randomBytes(4).toString("hex");
  const createdAt = new Date();
  const iso = createdAt.toISOString();
  const runId = `ev-${iso.slice(2, 10).replaceAll("-", "")}-${iso.slice(11, 16).replaceAll(":", "")}-${nonce}`;
  const seed: EvalSeed = { nonce, now: createdAt.getTime() };
  const token = randomBytes(24).toString("hex");
  log(
    `run ${runId}: ${String(tasks.length)} task(s), k=${String(args.k)}, label ${args.label}, load ${load1().toFixed(2)}`,
  );

  const copy = setupEvalCopy({
    homeDir: scope.evalHome,
    realStateDir,
    realHome,
    port: EVAL_PORT,
    token,
    loopSwitches: args.loopSwitches,
    configSwitches: args.configSwitches,
    seedFiles: seedFilesFor(tasks, seed),
  });
  log(
    `copy: ${String(copy.copiedEntries)} entries, ${String(copy.changes.length)} changes, home ${copy.homeDir}`,
  );
  fs.mkdirSync(scope.resultsDir, { recursive: true });
  fs.writeFileSync(
    path.join(scope.resultsDir, "setup.json"),
    `${JSON.stringify({ runId, changes: copy.changes }, null, 2)}\n`,
  );
  fs.rmSync(scope.rowsPath, { force: true });

  const gateway = await startEvalGateway({
    repoRoot,
    spec: { port: EVAL_PORT, homeDir: scope.evalHome },
    token,
    logPath: path.join(scope.evalHome, "gateway.log"),
    tripwire: pathToFileURL(
      path.join(repoRoot, "src", "agent-engine", "eval", "tripwire-preload.mjs"),
    ).href,
    realStateDir,
    directHosts: readDirectHosts(process.env[DIRECT_HOSTS_ENV]),
    debugContext: args.debugContext,
    timeoutMs: 240_000,
  });
  // The client stores the device token this gateway issues: into the copy, not the real directory.
  const unpinStateDir = pinProcessStateDir(copy.stateDir);
  let connection: GatewayConnection | null = null;
  const rows: AttemptRow[] = [];
  let model = "unknown";
  let failure: unknown = null;
  try {
    assertIsolated({
      gateways: [{ name: "eval", pid: gateway.pid }],
      realStateDir,
      forbiddenPorts: FORBIDDEN_PORTS,
    });
    connection = await connectGateway({ port: EVAL_PORT, token, timeoutMs: 30_000 });
    // config.get answers with a ConfigFileSnapshot; `config` is the validated on-disk config.
    const snapshot = await connection.request<{
      config?: { agents?: { defaults?: { model?: { primary?: unknown } } } };
    }>("config.get", {}, 30_000);
    const primary = snapshot.config?.agents?.defaults?.model?.primary;
    model = typeof primary === "string" ? primary : "unknown";

    // A probe turn proves the model answers before anything is measured.
    const probe = await playTurn({
      gateway,
      connection,
      copy,
      sessionKey: `agent:main:${runId}-probe`,
      spec: { prompt: "请只回复一个词：pong" },
    });
    log(
      `probe: ${probe.error === null ? "final" : "error"} in ${(probe.wallMs / 1000).toFixed(1)}s${probe.error === null ? "" : ` | ${probe.error}`}`,
    );
    if (probe.error !== null) {
      throw new Error(`the eval gateway failed its probe: ${probe.error}`);
    }

    for (const task of tasks) {
      for (let attempt = 1; attempt <= args.k; attempt += 1) {
        const row = await playAttempt({
          gateway,
          connection,
          copy,
          runId,
          seed,
          task,
          attempt,
          onRateLimit: (message) => log(`rate limit on ${message}`),
        });
        rows.push(row);
        fs.appendFileSync(scope.rowsPath, `${JSON.stringify(row)}\n`);
        log(rowLine(row));
        if (gateway.linesWith(TRIPWIRE_MARKER).length > 0) {
          throw new Error(
            "isolation violated: the gateway's write tripwire refused a write under the real state directory",
          );
        }
        await sleep(ATTEMPT_PAUSE_MS);
      }
    }
  } catch (caught) {
    failure = caught;
  }
  // While the gateway is still up: prove isolation again, whatever happened above.
  let afterPorts: number[] = [];
  try {
    afterPorts = assertIsolatedAfter({ gateway, realStateDir, runId }).ports;
  } catch (caught) {
    failure ??= caught;
  }
  connection?.close();
  await gateway.stop();
  unpinStateDir();
  const tripwireRefusals = gateway.linesWith(TRIPWIRE_MARKER).length;
  if (tripwireRefusals > 0) {
    failure ??= new Error("isolation violated: the gateway's write tripwire refused a write");
  }
  const tracesAfter = countNamedUnder(realStateDir, runId);
  if (tracesAfter !== 0) {
    failure ??= new Error("isolation violated: the run id appears under the real state directory");
  }

  // With the gateway stopped its trace is complete: say what changed from each request to the next.
  const bySession = requestsBySession(readCacheTrace(path.join(copy.stateDir, CACHE_TRACE_FILE)));
  for (const row of rows) {
    row.requests = stabilityOfAttempt(row, bySession).requests;
  }
  fs.writeFileSync(scope.rowsPath, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));

  const summaries = tasks.map((task) => summarizeTask(task, rows, args.k));
  const runReport: RunReport = {
    label: args.label,
    runId,
    createdAt: createdAt.toISOString(),
    finishedAt: failure === null ? new Date().toISOString() : null,
    k: args.k,
    repo: repoState(repoRoot),
    model,
    loopSwitches: args.loopSwitches,
    configSwitches: args.configSwitches,
    tasks: summaries,
    order: tasks.map((task) => task.id),
    attempts: rows.length,
    passedAttempts: rows.filter((row) => row.ok).length,
    tasksPassed: summaries.filter((task) => task.passK).length,
    fixedOverhead: fixedOverheadOf(
      gateway.keyLines.map((entry) => entry.line),
      rows,
    ),
    cache: summarizeCache(rows),
    isolation: { beforePorts: [EVAL_PORT], afterPorts, tracesAfter, tripwireRefusals },
  };
  fs.writeFileSync(
    path.join(scope.resultsDir, "report.json"),
    `${JSON.stringify(runReport, null, 2)}\n`,
  );
  fs.writeFileSync(path.join(scope.resultsDir, "report.md"), `${renderReport(runReport)}\n`);
  if (args.compare !== null) {
    const baseline = JSON.parse(fs.readFileSync(scope.baselineReportPath, "utf8")) as RunReport;
    const text = renderComparison(buildComparison(runReport, baseline));
    fs.writeFileSync(path.join(scope.resultsDir, "comparison.md"), `${text}\n`);
    process.stdout.write(`${text}\n`);
  }
  process.stdout.write(`${renderReport(runReport)}\n`);
  log(`results: ${scope.resultsDir}`);
  if (failure !== null) {
    throw failure instanceof Error ? failure : new Error(String(failure));
  }
}

async function runEval(args: Args): Promise<void> {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const realHome = requireEnv("HOME");
  const realStateDir = path.join(realHome, ".kaijibot");
  const tasks = selectTasks(args.filter ?? "");
  const evalHome = resolveEvalHome(DEFAULT_EVAL_ROOT, args.label);
  const resultsDir = path.join(repoRoot, "test", "eval", "results", args.label);
  const rowsPath = path.join(resultsDir, "rows.jsonl");
  if (!args.fresh && (fs.existsSync(evalHome) || fs.existsSync(resultsDir))) {
    throw new Error(
      `label "${args.label}" already has a copy or results; pass --fresh to replace both`,
    );
  }
  const baselineReportPath = path.join(
    repoRoot,
    "test",
    "eval",
    "results",
    args.compare ?? "none",
    "report.json",
  );
  if (args.compare !== null && !fs.existsSync(baselineReportPath)) {
    throw new Error(`no report.json for label "${args.compare}"`);
  }
  const scope: RunScope = {
    args,
    repoRoot,
    realHome,
    realStateDir,
    tasks,
    evalHome,
    resultsDir,
    rowsPath,
    baselineReportPath,
  };
  const uninstallTripwire = installWriteTripwire(realStateDir);
  try {
    await runAll(scope);
  } finally {
    uninstallTripwire();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "list") {
    listTasks();
    return;
  }
  await runEval(args);
}

await main();

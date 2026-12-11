#!/usr/bin/env node
// Health + summary readout for one agent-eval arm.
//
// Judge an eval arm BEFORE reading its numbers (auto-thinking A/B, 2026-12-11):
// a load-polluted arm, a rate-limited arm or a runner that reran its turns all
// look like ordinary results in report.json.
//
//   node scripts/eval-arm-health.mjs <label>            (from the repo root)
//   node scripts/eval-arm-health.mjs <repoRoot> <label>
//
// Reads only test/eval/results/<label>/{report.json,rows.jsonl} and
// ~/.cache/kaijibot-eval/<label>/gateway.log. Prints:
//   - attempts / pass^k / attempts passed, config switches, the dist build;
//   - load1 min / median / p90 / max as seen by each attempt;
//   - rate-limited rows, failures without a model call, and the count of
//     "unsupported thinking level for …; retrying with" rerun lines in the
//     gateway log (0 in a healthy arm).

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const repoRoot = args.length >= 2 ? args[0] : process.cwd();
const label = args.length >= 2 ? args[1] : args[0];
if (!label) {
  console.error("usage: node eval-arm-health.mjs [<repoRoot>] <label>");
  process.exit(2);
}

const dir = join(repoRoot, "test", "eval", "results", label);
const reportPath = join(dir, "report.json");
if (!existsSync(reportPath)) {
  console.error(`no report.json under ${dir}`);
  process.exit(2);
}
const report = JSON.parse(readFileSync(reportPath, "utf8"));
const rows = readFileSync(join(dir, "rows.jsonl"), "utf8")
  .split("\n")
  .filter((line) => line.trim().length > 0)
  .map((line) => JSON.parse(line));

const gatewayLog = join(homedir(), ".cache", "kaijibot-eval", label, "gateway.log");
const gatewayText = existsSync(gatewayLog) ? readFileSync(gatewayLog, "utf8") : "";
const rerunLines = (gatewayText.match(/unsupported thinking level for /g) ?? []).length;

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) {
    return null;
  }
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function pct(values, p) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length === 0
    ? null
    : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}
const round = (value) =>
  value === null || value === undefined ? null : Math.round(value * 10) / 10;

const loads = rows.map((row) => row.load1).filter((value) => typeof value === "number");
const passK = report.tasks.filter((task) => task.passK).length;
const rateLimited = rows.filter(
  (row) => row.retries > 0 || /rate limit|429|1308|1302/i.test(row.error ?? ""),
);
const silentFailures = rows.filter((row) => !row.ok && row.modelCalls === 0);

console.log(`label=${label} model=${report.model}`);
console.log(`configSwitches=${JSON.stringify(report.configSwitches)}`);
console.log(`distMtime=${report.repo?.distMtime} finishedAt=${report.finishedAt}`);
console.log(
  `attempts=${rows.length} (report says ${report.attempts}) attemptsPassed=${rows.filter((r) => r.ok).length}`,
);
console.log(`tasks pass^k=${passK}/${report.tasks.length} tasksPassedFlag=${report.tasksPassed}`);
console.log(
  `load1 min=${round(Math.min(...loads))} median=${round(median(loads))} p90=${round(pct(loads, 0.9))} max=${round(Math.max(...loads))}`,
);
console.log(
  `rateLimitedRows=${rateLimited.length} silentFailures(no model call)=${silentFailures.length} rerunLinesInGatewayLog=${rerunLines}`,
);
const categories = [...new Set(report.tasks.map((task) => task.category))];
for (const category of categories) {
  const tasks = report.tasks.filter((task) => task.category === category);
  const reasoning = tasks.map((task) => task.medianReasoningTokens).filter((v) => v !== null);
  const wall = tasks.map((task) => task.medianWallMs).filter((v) => v !== null);
  console.log(
    `${category}: tasks=${tasks.length} passK=${tasks.filter((t) => t.passK).length} reasoningMedian=${round(median(reasoning))} wallMedianMs=${round(median(wall))}`,
  );
}
const failing = report.tasks.filter((task) => !task.passK);
if (failing.length > 0) {
  console.log(
    `failing tasks: ${failing.map((task) => `${task.id} ${String(task.passedAttempts)}/${String(task.k)}`).join(", ")}`,
  );
}

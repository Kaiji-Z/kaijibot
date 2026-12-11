#!/usr/bin/env node
// Per-task routed thinking level + outcome readout for one agent-eval arm.
//
// When an A/B differs in thinking levels, the first question is which level
// each task actually ran at and where the failures sit (auto-thinking A/B,
// 2026-12-11: all three regressions sat on the low tier).
//
//   node scripts/eval-arm-routing.mjs <label>            (from the repo root)
//   node scripts/eval-arm-routing.mjs <repoRoot> <label>
//
// Joins rows.jsonl (sessionKeys) -> the eval home's sessions.json (sessionId)
// -> gateway.log ("embedded run start … thinking=<level>") and prints, per
// task, the level and outcome of every attempt, then a level tally.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const repoRoot = args.length >= 2 ? args[0] : process.cwd();
const label = args.length >= 2 ? args[1] : args[0];
if (!label) {
  console.error("usage: node eval-arm-routing.mjs [<repoRoot>] <label>");
  process.exit(2);
}

const dir = join(repoRoot, "test", "eval", "results", label);
const rowsPath = join(dir, "rows.jsonl");
if (!existsSync(rowsPath)) {
  console.error(`no rows.jsonl under ${dir}`);
  process.exit(2);
}
const home = join(homedir(), ".cache", "kaijibot-eval", label);
const rows = readFileSync(rowsPath, "utf8")
  .split("\n")
  .filter((line) => line.trim().length > 0)
  .map((line) => JSON.parse(line));

const sessionsPath = join(home, ".kaijibot", "agents", "main", "sessions", "sessions.json");
const sessions = existsSync(sessionsPath) ? JSON.parse(readFileSync(sessionsPath, "utf8")) : {};
const sidOf = new Map(
  Object.entries(sessions).map(([key, value]) => [
    key,
    typeof value === "string" ? value : value?.sessionId,
  ]),
);

const logPath = join(home, "gateway.log");
// ANSI color codes sit between the words of a log line; strip them first.
const ANSI_COLORS = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;]*m`, "g");
const logText = existsSync(logPath) ? readFileSync(logPath, "utf8").replace(ANSI_COLORS, "") : "";
const levelOf = new Map();
for (const line of logText.split("\n")) {
  const match = line.match(
    /embedded run start: runId=\S+ sessionId=(\S+) provider=\S+ model=\S+ thinking=(\S+)/,
  );
  if (match && !levelOf.has(match[1])) {
    levelOf.set(match[1], match[2]);
  }
}

const byTask = new Map();
for (const row of rows) {
  const list = byTask.get(row.taskId) ?? [];
  list.push(row);
  byTask.set(row.taskId, list);
}

const levelTally = {};
for (const [taskId, list] of [...byTask.entries()].toSorted((a, b) => a[0].localeCompare(b[0]))) {
  const parts = list
    .toSorted((a, b) => a.attempt - b.attempt)
    .map((row) => {
      const sid = sidOf.get(row.sessionKeys?.[0] ?? "");
      const level = sid ? (levelOf.get(sid) ?? "?") : "?";
      levelTally[level] = (levelTally[level] ?? 0) + 1;
      const reasoning = row.turns?.reduce((acc, turn) => acc + (turn.reasoningTokens ?? 0), 0);
      return `k${row.attempt}:${level}${row.ok ? "" : " FAIL"}(r=${String(reasoning ?? "?")},tools=${String(row.toolCalls)})`;
    });
  console.log(`${taskId.padEnd(22)} ${String(list[0]?.category).padEnd(12)} ${parts.join("  ")}`);
}
console.log(`level tally over attempts: ${JSON.stringify(levelTally)}`);

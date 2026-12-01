#!/usr/bin/env node
// Runs the agent-loop eval: `bun src/agent-engine/eval/run.ts <arguments>`.
//
//   node scripts/agent-eval.mjs --list
//   node scripts/agent-eval.mjs --k 3 --label baseline
//   node scripts/agent-eval.mjs --k 3 --label final --compare baseline
//
// Build first (`pnpm build`): the eval starts the gateway from dist. What the
// run does, how it stays isolated and where it writes is documented at the top
// of `src/agent-engine/eval/run.ts`.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bun = process.env.KAIJIBOT_EVAL_BUN ?? "bun";
const result = spawnSync(
  bun,
  [path.join(repoRoot, "src", "agent-engine", "eval", "run.ts"), ...process.argv.slice(2)],
  { cwd: repoRoot, stdio: "inherit" },
);
if (result.error !== undefined && result.error.code === "ENOENT") {
  process.stderr.write(
    `${bun} was not found: the eval runner is TypeScript and runs on bun (set KAIJIBOT_EVAL_BUN to its path)\n`,
  );
  process.exit(1);
}
process.exit(result.status ?? 1);

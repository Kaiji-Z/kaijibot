#!/usr/bin/env node

// Gates how much of the repo may still depend on the pi loop-layer packages that
// the in-house agent loop (src/agent-engine/) replaces. `pnpm check` runs it.
// Limits only go down: M2 takes sessionManagerOutsideRunner to 0, M3
// valueImportsOutsideRunner, M4 importingFilesOutsidePiPath and mockingTestFiles.
//
// Usage: node scripts/check-loop-layer-usage.mjs [--list]

import { collectUsage, summarizeUsage } from "./lib/loop-layer-usage.mjs";
import { resolveRepoRoot, runAsScript } from "./lib/ts-guard-utils.mjs";

// Measured 2026-11-29 on main@6155e287c7 (source files; `dist/` is not scanned).
const LIMITS = {
  sessionManagerOutsideRunner: 9,
  valueImportsOutsideRunner: 17,
  importingFilesOutsidePiPath: 165,
  mockingTestFiles: 9,
};

async function main() {
  const listAll = process.argv.includes("--list");
  const { files } = summarizeUsage(await collectUsage(resolveRepoRoot(import.meta.url)));
  const exceeded = [];
  console.log("Loop-layer usage:");
  for (const [name, limit] of Object.entries(LIMITS)) {
    const counted = files[name];
    const over = counted.length > limit;
    if (over) {
      exceeded.push(`${name}=${counted.length} (limit ${limit})`);
    }
    console.log(`  ${name}=${counted.length} (limit ${limit})`);
    if ((over || listAll) && counted.length > 0) {
      for (const file of counted) {
        console.log(`    ${file}`);
      }
    }
  }
  if (exceeded.length > 0) {
    console.error(`Loop-layer usage grew: ${exceeded.join(", ")}`);
    console.error(
      "Do not add uses of @earendil-works/pi-agent-core or @earendil-works/pi-coding-agent; " +
        "they are being replaced by src/agent-engine/ (docs/agent-engine/README.md).",
    );
    process.exit(1);
  }
}

runAsScript(import.meta.url, main);

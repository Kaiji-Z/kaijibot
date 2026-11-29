#!/usr/bin/env node

// Gates how much of the repo may still depend on the pi loop-layer packages that
// the in-house agent loop (src/agent-engine/) replaces. `pnpm check` runs it.
// Limits only go down. `sessionManagerOutsideRunner` reached 0 in M2 (the gateway,
// commands and memory read and write sessions through the engine's store);
// `valueImportsOutsideRunner` reached 0 in M3 (model discovery builds the
// engine's registry and auth storage); `importingFilesOutsidePiPath` fell from
// 165 to 67 when `src/` took the loop vocabulary from the engine's `types.ts`,
// to 53 when its hooks, tool adapter, skill modules and SDK entry stopped
// naming pi-coding-agent, to 22 when the extensions took `StreamFn` and the
// other loop types from `kaijibot/plugin-sdk/agent-harness-runtime`, to 6
// when the tests that build and read session files went through the engine's
// store, and to 0 when the tests that hold the engine's ports against pi's
// own classes started taking them from one module on the pi path and the
// runner's end-to-end test moved into the runner directory (M4).
// `mockingTestFiles` went from 9 to 1 in the same milestone: what remains is
// the runner's own attempt harness, which mocks the package it exercises and
// goes with the pi path.

// Usage: node scripts/check-loop-layer-usage.mjs [--list]

import { collectUsage, summarizeUsage } from "./lib/loop-layer-usage.mjs";
import { resolveRepoRoot, runAsScript } from "./lib/ts-guard-utils.mjs";

// sessionManagerOutsideRunner and valueImportsOutsideRunner: measured
// 2026-11-29 on main@6155e287c7 and main@26e0b2a9c4; importingFilesOutsidePiPath
// and mockingTestFiles: 0 and 1 since 2026-11-30 (M4; source files; `dist/` is
// not scanned).
const LIMITS = {
  sessionManagerOutsideRunner: 0,
  valueImportsOutsideRunner: 0,
  importingFilesOutsidePiPath: 0,
  mockingTestFiles: 1,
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

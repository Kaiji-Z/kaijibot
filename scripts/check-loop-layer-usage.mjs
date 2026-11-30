#!/usr/bin/env node

// Gates that nothing in the repo depends on the pi loop-layer packages that the
// in-house agent loop (src/agent-engine/) replaced. `pnpm check` runs it.
// pi's loop was removed on 2026-11-30 together with both packages, so every
// limit is 0 and no file is exempt. The counters got there in steps:
// `sessionManagerOutsideRunner` reached 0 in M2 (the gateway, commands and
// memory read and write sessions through the engine's store);
// `valueImportsOutsideRunner` reached 0 in M3 (model discovery builds the
// engine's registry and auth storage); `importingFiles` fell from
// 165 to 67 when `src/` took the loop vocabulary from the engine's `types.ts`,
// to 53 when its hooks, tool adapter, skill modules and SDK entry stopped
// naming pi-coding-agent, to 22 when the extensions took `StreamFn` and the
// other loop types from `kaijibot/plugin-sdk/agent-harness-runtime`, to 6
// when the tests that build and read session files went through the engine's
// store, and to 0 in M5b, when the last test that held the engine's ports
// against pi's own classes retired with the packages. `mockingTestFiles` went
// from 9 to 0 in the same two milestones.

// Usage: node scripts/check-loop-layer-usage.mjs [--list]

import { collectUsage, summarizeUsage } from "./lib/loop-layer-usage.mjs";
import { resolveRepoRoot, runAsScript } from "./lib/ts-guard-utils.mjs";

// Both gates: 0 since 2026-11-30 (M5b; source files; `dist/` is not scanned).
const LIMITS = {
  importingFiles: 0,
  mockingTestFiles: 0,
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
        "pi's loop was removed and KaijiBot's own loop lives in src/agent-engine/ (docs/agent-engine/README.md).",
    );
    process.exit(1);
  }
}

runAsScript(import.meta.url, main);

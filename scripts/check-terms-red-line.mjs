#!/usr/bin/env node

// Gates that nothing under src/ or extensions/ reads a vendor's credential file or calls its
// internal endpoint: the terms red line the antigravity-quota goal set for its own code
// (.goal/SPEC-antigravity-quota.md §3 C4, pinned for that code by
// src/acp/terms-red-line.test.ts). On 2027-01-02 the operator authorized removing the
// OpenClaw-era routes the same grep found elsewhere in the tree, and this gate keeps the count
// from growing back while it is taken down in steps. The counter got there in steps:
// 7 when the gate was written — the google plugin's own OAuth client to Google's Code Assist
// endpoint (extensions/google/oauth.shared.ts), the quota read on the same endpoint
// (src/infra/provider-usage.fetch.gemini.ts), a Claude CLI credentials path
// (src/agents/cli-credentials.ts), and the endpoint as test data in two test-support files;
// 4 when the test data took a reserved host that resolves nowhere; 1 when the google plugin's
// own OAuth client to the Code Assist endpoint left with its quota read; 0 on 2027-01-02 when
// the last one left — the Claude CLI credentials module and the sync, the doctor line and the
// anthropic plugin's CLI-auth seam that read it. LIMIT stays 0: never up again.

// Usage: node scripts/check-terms-red-line.mjs [--list]

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveRepoRoot, runAsScript } from "./lib/ts-guard-utils.mjs";

// The SPEC's pattern, verbatim. `.test.ts` files are left out as they were there: a test may
// spell the pattern out — the pin does.
const PATTERN =
  /daily-cloudcode-pa|cloudcode-pa\.googleapis|antigravity-cli\/.*(token|credential)|\.credentials\.json/;
const ROOTS = ["src", "extensions"];
const SKIPPED_DIRS = new Set(["node_modules", "dist", "dist-runtime"]);
const LIMIT = 0;

function typescriptFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) {
        out.push(...typescriptFiles(full));
      }
    } else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

export function collectTermsRedLineHits(repoRoot) {
  const hits = [];
  for (const root of ROOTS) {
    for (const file of typescriptFiles(path.join(repoRoot, root))) {
      const lines = readFileSync(file, "utf8").split("\n");
      for (let index = 0; index < lines.length; index += 1) {
        PATTERN.lastIndex = 0;
        if (PATTERN.test(lines[index])) {
          hits.push(`${path.relative(repoRoot, file)}:${index + 1}`);
        }
      }
    }
  }
  return hits.toSorted();
}

async function main() {
  const listAll = process.argv.includes("--list");
  const hits = collectTermsRedLineHits(resolveRepoRoot(import.meta.url));
  console.log(`Terms red line: hits=${hits.length} (limit ${LIMIT})`);
  if (hits.length > 0 && (listAll || hits.length > LIMIT)) {
    for (const hit of hits) {
      console.log(`    ${hit}`);
    }
  }
  if (hits.length > LIMIT) {
    console.error(
      "Terms red line grew: a vendor's credential path or internal endpoint came back.",
    );
    console.error(
      "Drive a vendor's own agent through its supported client interface; never read its " +
        "credential file or call its internal endpoint (AGENTS.md, Collaboration / Safety Notes).",
    );
    process.exit(1);
  }
}

runAsScript(import.meta.url, main);

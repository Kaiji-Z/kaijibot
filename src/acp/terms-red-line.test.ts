import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// C4 (.goal/SPEC-antigravity-quota.md §3): the terms red line as a test — the code that drives a vendor's
// agent never reads the vendor's credentials and never calls its internal endpoints. The pattern is the
// SPEC's; the scope is this goal's code (the operator's decision, 2027-01-02): the ACP control plane and
// client layer, and the bundled vendor backend. A second vendor backend joins ROOTS when it lands.
//
// The repository-wide grep this grew out of has seven hits, all in OpenClaw-era code (the google plugin's
// own OAuth client to the Code Assist endpoint, a Claude CLI credentials path, two test-support files) —
// recorded in .goal/evidence/antigravity-quota/C4-red.txt, not this line's business.

const RED_LINE =
  /daily-cloudcode-pa|cloudcode-pa\.googleapis|antigravity-cli\/.*(token|credential)|\.credentials\.json/;

const ROOTS = ["src/acp", "extensions/antigravity"];

function typescriptFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      out.push(...typescriptFiles(path));
    } else if (entry.name.endsWith(".ts")) {
      out.push(path);
    }
  }
  return out;
}

describe("terms red line (C4)", () => {
  it("the ACP code and the antigravity backend name no credential file and no internal endpoint", () => {
    const repoRoot = join(import.meta.dirname, "..", "..");
    const files = ROOTS.flatMap((root) => typescriptFiles(join(repoRoot, root)));
    // The walk found the code it is meant to judge, not an empty directory.
    expect(files.length).toBeGreaterThan(50);
    // This file spells the pattern out; it is the judge, not the accused.
    const hits = files
      .filter((file) => file !== import.meta.filename)
      .filter((file) => RED_LINE.test(readFileSync(file, "utf8")));
    expect(hits).toEqual([]);
  });
});

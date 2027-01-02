import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectTermsRedLineHits } from "../../scripts/check-terms-red-line.mjs";

// `scripts/check-terms-red-line.mjs` gates that nothing under src/ or extensions/ names a
// vendor's credential file or internal endpoint (the antigravity-quota goal's terms red line,
// made a repo gate on the operator's word, 2027-01-02). These tests run the collector on a
// made-up tree; what the real tree holds is the script's own output.

const roots: string[] = [];

function makeRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "terms-red-line-"));
  roots.push(root);
  return root;
}

function put(root: string, relative: string, line: string): void {
  const file = join(root, relative);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `const before = 1;\n${line}\n`);
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("check-terms-red-line", () => {
  it("names each line that carries a vendor's internal endpoint or credential path, with its line", () => {
    const root = makeRepo();
    put(root, "src/infra/quota.ts", `const url = "https://cloudcode-pa.googleapis.com/v1";`);
    put(root, "src/agents/creds.ts", `const path = ".claude/.credentials.json";`);
    put(
      root,
      "extensions/acme/token.ts",
      `readFileSync(home + "/antigravity-cli/oauth_token.json");`,
    );

    expect(collectTermsRedLineHits(root)).toEqual([
      "extensions/acme/token.ts:2",
      "src/agents/creds.ts:2",
      "src/infra/quota.ts:2",
    ]);
  });

  it("leaves tests, type declarations and build or dependency folders out, and reads only src and extensions", () => {
    const root = makeRepo();
    put(root, "src/acp/pin.test.ts", `const pattern = /daily-cloudcode-pa/;`);
    put(
      root,
      "src/acp/types.d.ts",
      `declare const base: "https://daily-cloudcode-pa.sandbox.googleapis.com";`,
    );
    put(
      root,
      "src/vendor-copy/node_modules/pkg/index.ts",
      `const url = "https://cloudcode-pa.googleapis.com";`,
    );
    put(root, "src/legacy/dist/out.ts", `const url = "https://cloudcode-pa.googleapis.com";`);
    put(root, "scripts/probe.mjs", `const url = "https://cloudcode-pa.googleapis.com";`);
    put(root, "docs/providers.md", `- https://cloudcode-pa.googleapis.com`);
    // Both roots stand, as in the repo; a clean file under each reads as nothing.
    put(root, "extensions/acme/clean.ts", `const endpoint = "https://api.acme.example/v1";`);

    expect(collectTermsRedLineHits(root)).toEqual([]);
  });
});

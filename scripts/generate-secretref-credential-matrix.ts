#!/usr/bin/env node
import path from "node:path";
import { writeSecretRefCredentialMatrixBaseline } from "../src/secrets/credential-matrix-baseline.js";

const args = new Set(process.argv.slice(2));
const checkOnly = args.has("--check");
const writeMode = args.has("--write");

if (checkOnly === writeMode) {
  console.error("Use exactly one of --check or --write.");
  process.exit(1);
}

const repoRoot = process.cwd();
const result = await writeSecretRefCredentialMatrixBaseline({ repoRoot, check: checkOnly });

if (checkOnly) {
  if (result.changed) {
    console.error(
      [
        "SecretRef credential matrix baseline drift detected.",
        `Expected current: ${path.relative(repoRoot, result.jsonPath)}`,
        "If this secret target registry change is intentional, run `pnpm secrets:matrix` and commit the updated baseline files.",
        "If not intentional, fix the secret target registry / unsupported-surface drift first.",
      ].join("\n"),
    );
    process.exit(1);
  }
  console.log(`OK ${path.relative(repoRoot, result.jsonPath)}`);
} else {
  console.log(
    result.changed
      ? `Wrote ${path.relative(repoRoot, result.jsonPath)}`
      : `OK ${path.relative(repoRoot, result.jsonPath)} (already current)`,
  );
}

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

// Builds the new Control UI (ui-next) into dist/control-ui-next while it coexists with the old
// Control UI (dist/control-ui). Same shape as build-control-ui.ts.
const repoRoot = path.resolve(import.meta.dirname, "..");
const viteBin = path.resolve(repoRoot, "node_modules", ".bin", "vite");
const result = spawnSync(process.execPath, [viteBin, "build"], {
  cwd: path.resolve(repoRoot, "ui-next"),
  stdio: "inherit",
  env: process.env,
});

const indexPath = path.resolve(repoRoot, "dist", "control-ui-next", "index.html");

if (existsSync(indexPath)) {
  console.log("[build-control-ui-next] new Control UI built successfully.");
  process.exit(0);
}

console.error("[build-control-ui-next] Build failed — index.html not found.");
process.exit(result.status ?? 1);

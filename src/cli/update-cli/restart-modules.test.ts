import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const stopClient = vi.hoisted(() => ({ loadCount: 0 }));
vi.mock("../../infra/gateway-graceful-stop-client.js", () => {
  stopClient.loadCount += 1;
  return { stopGatewayGracefully: vi.fn() };
});

// The code that runs in the process which started the update after the package manager has
// replaced the package under it. A lazy import anywhere in here is first executed after that
// unless `loadRestartPhaseModules` loaded the module before.
const RESTART_PATH_SOURCES = [
  "src/cli/update-cli/update-command.ts",
  "src/cli/update-cli/restart-helper.ts",
  "src/cli/update-cli/restart-modules.ts",
  "src/cli/daemon-cli/lifecycle.ts",
  "src/cli/daemon-cli/lifecycle-core.ts",
  "src/cli/daemon-cli/restart-health.ts",
  "src/cli/daemon-cli/windows-unmanaged-restart.ts",
  "src/cli/daemon-cli/launchd-recovery.ts",
  "src/daemon/service.ts",
  "src/daemon/schtasks.ts",
  "src/infra/gateway-graceful-stop-client.ts",
  "src/infra/gateway-processes.ts",
  "src/infra/restart-handoff.ts",
] as const;

// src/cli/update-cli -> the repository root.
const repoRoot = path.resolve(import.meta.dirname, "../../..");
const lazyImportPattern = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** The modules a source file loads lazily, as paths from the repo root. Builtins are not files. */
function lazyImportsOf(source: string): string[] {
  const text = fs.readFileSync(path.join(repoRoot, source), "utf8");
  return [...text.matchAll(lazyImportPattern)]
    .map((match) => match[1] ?? "")
    .filter((specifier) => specifier.startsWith("."))
    .map((specifier) =>
      path.relative(repoRoot, path.resolve(repoRoot, path.dirname(source), specifier)),
    );
}

describe("update restart modules", () => {
  it("loads the graceful stop client", async () => {
    const { loadRestartPhaseModules } = await import("./restart-modules.js");

    await loadRestartPhaseModules();

    expect(stopClient.loadCount).toBe(1);
  });

  it("loads every module the restart path imports lazily", async () => {
    // Each path is listed by hand, so this is a set comparison of readable names.
    const preloaded = new Set(lazyImportsOf("src/cli/update-cli/restart-modules.ts"));
    const needed = new Set(RESTART_PATH_SOURCES.flatMap((source) => lazyImportsOf(source)));

    expect([...needed].filter((module) => !preloaded.has(module))).toEqual([]);
    expect(preloaded.size).toBeGreaterThan(0);
  });
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

const { CI_CHECK_STEPS, extractCiCheckRunSteps, runCiChecks } =
  await import("../../scripts/check-ci.support.mjs");

describe("check-ci: the local gate mirrors the CI Check job", () => {
  it("lists exactly the Check job's steps, in CI's order", () => {
    const workflow = YAML.parse(read(".github/workflows/ci.yml"));
    expect(extractCiCheckRunSteps(workflow)).toEqual([...CI_CHECK_STEPS]);
  });

  it("starts with pnpm check, so one run covers the whole job", () => {
    expect(CI_CHECK_STEPS[0]).toBe("pnpm check");
  });

  it("release.sh runs it before it touches the version, the tag or a remote", () => {
    const script = read("scripts/release.sh");
    const gate = script.indexOf("node scripts/check-ci.mjs");
    const bump = script.indexOf("pkg.version = ");
    const tag = script.indexOf('git tag "v${VERSION}"');
    const push = script.indexOf("git push origin");

    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(bump);
    expect(bump).toBeLessThan(tag);
    expect(tag).toBeLessThan(push);
  });

  it("is reachable as pnpm check:ci", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["check:ci"]).toBe("node scripts/check-ci.mjs");
  });
});

describe("check-ci: runCiChecks", () => {
  const spawnOf =
    (exitByCommand: Record<string, number | null>) =>
    (command: string): { status: number | null; error?: Error } => {
      calls.push(command);
      const status = command in exitByCommand ? exitByCommand[command] : 0;
      return status === null ? { status: null, error: new Error("spawn failed") } : { status };
    };
  let calls: string[] = [];

  it("runs every step in order while they pass", () => {
    calls = [];
    const result = runCiChecks(["a", "b", "c"], { spawn: spawnOf({}) });
    expect(calls).toEqual(["a", "b", "c"]);
    expect(result).toEqual({ ok: true, ran: ["a", "b", "c"], failed: null });
  });

  it("stops at the first failing step, as the job does", () => {
    calls = [];
    const result = runCiChecks(["a", "b", "c"], { spawn: spawnOf({ b: 1 }) });
    expect(calls).toEqual(["a", "b"]);
    expect(result).toEqual({ ok: false, ran: ["a", "b"], failed: "b" });
  });

  it("a step that could not start counts as a failure of that step", () => {
    calls = [];
    const result = runCiChecks(["a"], { spawn: spawnOf({ a: null }) });
    expect(result).toEqual({ ok: false, ran: ["a"], failed: "a" });
  });
});

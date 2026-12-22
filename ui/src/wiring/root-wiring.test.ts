import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

type RunPlan = {
  config: string;
  forwardedArgs: string[];
  includePatterns: string[] | null;
  watchMode: boolean;
};

// scripts/test-projects.test-support.mjs has a type declaration; the plain .js / .mjs scripts
// exercised below do not, so each one is loaded in a child process and only JSON crosses back.
const support = (await import("../../../scripts/test-projects.test-support.mjs")) as unknown as {
  buildVitestRunPlans: (args: string[], cwd?: string) => RunPlan[];
  listRoutedVitestConfigs: () => string[];
};

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function evalScript<T>(relativePath: string, expression: string): T {
  const moduleUrl = new URL(relativePath, `file://${repoRoot}/`).href;
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(moduleUrl)});\nprocess.stdout.write(JSON.stringify(await (${expression})(m)));`,
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, KB_TEST_REPO_ROOT: repoRoot },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return JSON.parse(output) as T;
}

const scratchDirs: string[] = [];

function makeScratchRepo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "control-ui-wiring-"));
  scratchDirs.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    const target = path.join(root, relativePath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

afterAll(() => {
  for (const dir of scratchDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ui lane routing", () => {
  it("routes a ui test file to the ui lane", () => {
    expect(support.buildVitestRunPlans(["ui/src/app/router.test.ts"], repoRoot)).toEqual([
      {
        config: "vitest/vitest.ui.config.ts",
        forwardedArgs: [],
        includePatterns: ["ui/src/app/router.test.ts"],
        watchMode: false,
      },
    ]);
  });

  it("routes the ui package root to the ui lane", () => {
    expect(support.buildVitestRunPlans(["ui"], repoRoot)[0]).toMatchObject({
      config: "vitest/vitest.ui.config.ts",
      includePatterns: ["ui/**/*.test.{ts,tsx}"],
    });
  });

  it("collects React test files (.test.tsx) for ui directories, other families keep .test.ts", () => {
    // A directory that does not exist is not a target at all, so only real directories are used here.
    const plansFor = (target: string) => support.buildVitestRunPlans([target], repoRoot)[0];
    expect(plansFor("ui/src/wiring")).toMatchObject({
      includePatterns: ["ui/src/wiring/**/*.test.{ts,tsx}"],
    });
    expect(plansFor("ui/src/wiring/root-wiring.test.ts")).toMatchObject({
      includePatterns: ["ui/src/wiring/root-wiring.test.ts"],
    });
    expect(plansFor("ui/src/wiring/panel.test.tsx")).toMatchObject({
      includePatterns: ["ui/src/wiring/panel.test.tsx"],
    });
    expect(plansFor("ui/src/main.tsx")).toMatchObject({
      includePatterns: ["ui/src/**/*.test.{ts,tsx}"],
    });
    expect(plansFor("src/infra")).toMatchObject({
      includePatterns: expect.arrayContaining(["src/infra/**/*.test.ts"]),
    });
  });

  it("lists the ui lane among the routed configs and the file exists", () => {
    expect(support.listRoutedVitestConfigs()).toContain("vitest/vitest.ui.config.ts");
    expect(existsSync(path.join(repoRoot, "vitest/vitest.ui.config.ts"))).toBe(true);
  });
});

describe("window-open lint scan roots", () => {
  it("scans the ui source tree", () => {
    const dirs = evalScript<string[]>(
      "scripts/check-no-raw-window-open.mjs",
      `async (m) => { const path = await import("node:path"); const root = process.env.KB_TEST_REPO_ROOT; return m.resolveScanDirs(root).map((dir) => path.relative(root, dir)); }`,
    );
    expect(dirs).toEqual(["ui/src"]);
  });

  it("reports a raw window.open in a .tsx file and skips test files", async () => {
    const root = makeScratchRepo({
      "ui/src/plain.ts": 'window.open("https://example.com");\n',
      "ui/src/Button.tsx": 'export const b = () => window.open("https://example.com");\n',
      "ui/src/safe.ts": "export const s = (url: string) => openExternalUrlSafe(url);\n",
      "ui/src/links.node.test.ts": 'window.open("https://example.com");\n',
      "ui/src/Panel.test.tsx": 'window.open("https://example.com");\n',
      "ui/node_modules/pkg/index.ts": 'window.open("https://example.com");\n',
    });
    const violations = evalScript<string[]>(
      "scripts/check-no-raw-window-open.mjs",
      `async (m) => await m.collectViolations(${JSON.stringify(root)})`,
    );
    expect(violations.toSorted()).toEqual(["ui/src/Button.tsx:1", "ui/src/plain.ts:1"]);
  });
});

describe("type-aware lint coverage", () => {
  it("includes the ui sources in the tsconfig oxlint type-checks against", () => {
    const oxlintTsconfig = JSON.parse(
      readFileSync(path.join(repoRoot, "tsconfig.oxlint.json"), "utf8"),
    ) as { include?: string[] };
    expect(oxlintTsconfig.include).toContain("ui/**/*");
  });
});

describe("build-all steps", () => {
  it("builds the Control UI (ui/) as the single default build", () => {
    const labels = evalScript<string[]>(
      "scripts/build-all.mjs",
      "(m) => m.BUILD_ALL_STEPS.map((step) => step.label)",
    );
    expect(labels.indexOf("build-control-ui")).toBeGreaterThan(-1);
    expect(labels.filter((label) => label.startsWith("build-control-ui"))).toEqual([
      "build-control-ui",
    ]);
    // The default build's source is ui/ and the Gateway-served directory name is unchanged.
    const source = readFileSync(path.join(repoRoot, "scripts/build-control-ui.ts"), "utf8");
    expect(source).toContain('path.resolve(repoRoot, "ui")');
    expect(source).toContain('"dist", "control-ui", "index.html"');
    const viteSource = readFileSync(path.join(repoRoot, "ui/vite.config.ts"), "utf8");
    expect(viteSource).toContain('"../dist/control-ui"');
  });
});

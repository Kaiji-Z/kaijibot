import os from "node:os";
import { describe, expect, it } from "vitest";

type RunSpec = {
  config: string;
  env: Record<string, string | undefined>;
  includeFilePath: string | null;
  includePatterns: string[] | null;
  pnpmArgs: string[];
  watchMode: boolean;
  outputFile: string;
};

type Classified = { key: string; off: string | undefined; on: string | undefined };

type Classification = {
  regression: Classified[];
  featureOnly: Classified[];
  alwaysBroken: Classified[];
  stablePassed: number;
  stableFailed: number;
  skippedBoth: number;
};

const {
  FlagDiffError,
  assertComparableRuns,
  classifyDiff,
  coerceFlagDiffSetValue,
  createFlagDiffRunSpecs,
  getFlagByPath,
  mergeReports,
  parseFlagDiffArgs,
  setFlagByPath,
} = (await import("../../scripts/regression-flag-diff.support.mjs")) as unknown as {
  FlagDiffError: new (code: string, message: string) => Error & { code: string };
  assertComparableRuns(
    onResults: Map<string, string>,
    offResults: Map<string, string>,
    params: { target: string; flagPath: string },
  ): void;
  classifyDiff(onResults: Map<string, string>, offResults: Map<string, string>): Classification;
  coerceFlagDiffSetValue(rawValue: string): boolean | number | string | null;
  createFlagDiffRunSpecs(params: {
    target: string;
    outputFile: string;
    configPath: string;
    baseEnv: Record<string, string | undefined>;
    tempDir?: string;
  }): RunSpec[];
  getFlagByPath(config: unknown, flagPath: string): unknown;
  mergeReports(reports: unknown[]): { testResults: unknown[]; numTotalTests: number };
  parseFlagDiffArgs(argv: string[]): {
    target: string;
    flagPath: string;
    sets: Array<{ key: string; value: boolean | number | string | null }>;
  };
  setFlagByPath<T>(config: T, flagPath: string, value: unknown): T;
};

function specsFor(target: string): RunSpec[] {
  return createFlagDiffRunSpecs({
    target,
    outputFile: "/tmp/flagdiff-out/results.json",
    configPath: "/tmp/flagdiff-out/on.json",
    baseEnv: { PATH: "/usr/bin" },
    tempDir: os.tmpdir(),
  });
}

describe("regression-flag-diff support", () => {
  it("routes every target through the same lane picker as `pnpm test`", () => {
    // Before the router was reused, every non-extension target ran in the
    // cognitive lane, where it could match zero tests and still report "no
    // regressions".
    const [engine] = specsFor("src/agent-engine");
    expect(engine?.config).toBe("vitest/vitest.unit.config.ts");
    expect(engine?.includePatterns).toEqual(["src/agent-engine/**/*.test.ts"]);
    expect(engine?.env.KAIJIBOT_CONFIG_PATH).toBe("/tmp/flagdiff-out/on.json");
    expect(engine?.env.PATH).toBe("/usr/bin");
    expect(engine?.pnpmArgs).toEqual(
      expect.arrayContaining([
        "vitest/vitest.unit.config.ts",
        "--reporter=json",
        "--outputFile=/tmp/flagdiff-out/results.json",
      ]),
    );
    expect(engine?.outputFile).toBe("/tmp/flagdiff-out/results.json");

    const [cognitive] = specsFor("src/cognitive/insight");
    expect(cognitive?.config).toBe("vitest/vitest.unit.config.ts");
    expect(cognitive?.includePatterns).toEqual(["src/cognitive/insight/**/*.test.ts"]);

    const [agents] = specsFor("src/agents/example.test.ts");
    expect(agents?.config).toBe("vitest/vitest.agents.config.ts");
    expect(agents?.includePatterns).toEqual(["src/agents/example.test.ts"]);

    const [gateway] = specsFor("src/gateway");
    expect(gateway?.config).toBe("vitest/vitest.gateway.config.ts");
    expect(gateway?.includePatterns).toEqual(["src/gateway/**/*.test.ts"]);

    const [extension] = specsFor("extensions/feishu");
    expect(extension?.config).toBe("vitest/vitest.extensions.config.ts");
    expect(extension?.includePatterns).toEqual(["extensions/feishu/**/*.test.ts"]);
  });

  it("refuses to compare runs where a side executed nothing", () => {
    const params = { target: "src/agent-engine", flagPath: "cognitive.enabled" };
    const ran = new Map([["a.test.ts :: works", "passed"]]);

    expect(() => assertComparableRuns(new Map(), new Map(), params)).toThrow(
      /either run executed no tests for target "src\/agent-engine"/u,
    );
    expect(() => assertComparableRuns(ran, new Map(), params)).toThrow(
      /the flag=off run executed no tests/u,
    );
    expect(() =>
      assertComparableRuns(new Map([["a.live.test.ts :: live", "skipped"]]), ran, params),
    ).toThrow(/the flag=on run executed no tests/u);
    expect(() => assertComparableRuns(ran, ran, params)).not.toThrow();
  });

  it("classifies per-test outcomes", () => {
    const on = new Map([
      ["f :: broke", "failed"],
      ["f :: only-with-flag", "passed"],
      ["f :: stable", "passed"],
      ["f :: always-red", "failed"],
      ["f :: live", "skipped"],
    ]);
    const off = new Map([
      ["f :: broke", "passed"],
      ["f :: only-with-flag", "failed"],
      ["f :: stable", "passed"],
      ["f :: always-red", "failed"],
      ["f :: live", "skipped"],
    ]);
    const diff = classifyDiff(on, off);
    expect(diff.regression.map((entry) => entry.key)).toEqual(["f :: broke"]);
    expect(diff.featureOnly.map((entry) => entry.key)).toEqual(["f :: only-with-flag"]);
    expect(diff.alwaysBroken.map((entry) => entry.key)).toEqual(["f :: always-red"]);
    expect(diff.stablePassed).toBe(1);
    expect(diff.stableFailed).toBe(0);
    // Skipped tests are not "always broken".
    expect(diff.skippedBoth).toBe(1);
  });

  it("toggles a nested boolean flag without touching the input config", () => {
    const config = { cognitive: { proactive: { enabled: false, maxDailyInsights: 2 } } };
    const enabled = setFlagByPath(config, "cognitive.proactive.enabled", true);
    expect(enabled).toEqual({
      cognitive: { proactive: { enabled: true, maxDailyInsights: 2 } },
    });
    expect(config.cognitive.proactive.enabled).toBe(false);
    expect(getFlagByPath(enabled, "cognitive.proactive.enabled")).toBe(true);
    expect(getFlagByPath(enabled, "cognitive.proactive.missing")).toBeUndefined();
  });

  it("merges the JSON reports of several run specs", () => {
    const merged = mergeReports([
      { testResults: [{ name: "a" }], numTotalTests: 2 },
      { testResults: [{ name: "b" }], numTotalTests: 3 },
      undefined,
    ]);
    expect(merged.testResults).toEqual([{ name: "a" }, { name: "b" }]);
    expect(merged.numTotalTests).toBe(5);
  });

  it("defaults to the cognitive suite and rejects malformed flag paths", () => {
    expect(parseFlagDiffArgs([])).toEqual({
      target: "src/cognitive",
      flagPath: "cognitive.enabled",
      sets: [],
    });
    expect(parseFlagDiffArgs(["src/cognitive", "--flag", "cognitive.proactive.enabled"])).toEqual({
      target: "src/cognitive",
      flagPath: "cognitive.proactive.enabled",
      sets: [],
    });
    expect(() => parseFlagDiffArgs(["--flag", "not a path"])).toThrow(FlagDiffError);
    expect(() => parseFlagDiffArgs(["--flag", "1abc"])).toThrow(FlagDiffError);
  });

  it("parses --set pairs with JSON-scalar coercion and rejects malformed pairs", () => {
    expect(
      parseFlagDiffArgs([
        "src/auto-reply",
        "--flag",
        "agents.defaults.thinkingAuto.enabled",
        "--set",
        "agents.defaults.thinkingDefault=auto",
        "--set",
        "agents.defaults.thinkingAuto.maxDailyEscalations=2",
      ]),
    ).toEqual({
      target: "src/auto-reply",
      flagPath: "agents.defaults.thinkingAuto.enabled",
      sets: [
        { key: "agents.defaults.thinkingDefault", value: "auto" },
        { key: "agents.defaults.thinkingAuto.maxDailyEscalations", value: 2 },
      ],
    });
    expect(coerceFlagDiffSetValue("true")).toBe(true);
    expect(coerceFlagDiffSetValue("false")).toBe(false);
    expect(coerceFlagDiffSetValue("24")).toBe(24);
    expect(coerceFlagDiffSetValue("auto")).toBe("auto");
    expect(() => parseFlagDiffArgs(["--set", "no-equals-sign"])).toThrow(FlagDiffError);
    expect(() => parseFlagDiffArgs(["--set", "=value"])).toThrow(FlagDiffError);
    expect(() => parseFlagDiffArgs(["--set", "bad key=v"])).toThrow(FlagDiffError);
  });

  it("pins a --set value into the config for both runs", () => {
    const config = { agents: { defaults: { thinkingDefault: "off" } } };
    const pinned = setFlagByPath(config, "agents.defaults.thinkingDefault", "auto");
    expect(getFlagByPath(pinned, "agents.defaults.thinkingDefault")).toBe("auto");
    // The original config object is untouched.
    expect(config.agents.defaults.thinkingDefault).toBe("off");
  });
});

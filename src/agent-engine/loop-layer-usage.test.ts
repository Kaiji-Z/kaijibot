import { describe, expect, it } from "vitest";
import {
  analyzeSource,
  type UsageEntry,
  type UsageGate,
  summarizeUsage,
} from "../../scripts/lib/loop-layer-usage.mjs";

/**
 * `scripts/check-loop-layer-usage.mjs` gates the removal of the pi loop-layer
 * packages (docs/agent-engine/README.md). The test lives with the engine because
 * CI's unit shard collects `src/agent-engine/`; `src/scripts/` is not run by CI.
 */

const CORE = "@earendil-works/pi-agent-core";
const CODING = "@earendil-works/pi-coding-agent";

function entry(file: string, overrides: Partial<UsageEntry> = {}): UsageEntry {
  return {
    file,
    imports: [],
    valueImport: false,
    referencesSessionManager: false,
    mocksLoopLayer: false,
    ...overrides,
  };
}

function valueUse(specifier: string): Pick<UsageEntry, "imports" | "valueImport"> {
  return { imports: [{ specifier, line: 1, typeOnly: false }], valueImport: true };
}

function typeUse(specifier: string): Pick<UsageEntry, "imports" | "valueImport"> {
  return { imports: [{ specifier, line: 1, typeOnly: true }], valueImport: false };
}

function gates(): Record<UsageGate, string[]> {
  return {
    sessionManagerOutsideRunner: [],
    valueImportsOutsideRunner: [],
    importingFilesOutsidePiPath: [],
    mockingTestFiles: [],
  };
}

describe("analyzeSource", () => {
  it("counts only imports of the two loop-layer packages", () => {
    const usage = analyzeSource(
      [
        `import { streamSimple } from "@earendil-works/pi-ai";`,
        `import type { Agent } from "${CORE}";`,
        `import { createAgentSession } from "${CODING}";`,
      ].join("\n"),
      "sample.ts",
    );

    expect(usage.imports).toEqual([
      { specifier: CORE, line: 2, typeOnly: true },
      { specifier: CODING, line: 3, typeOnly: false },
    ]);
    expect(usage.valueImport).toBe(true);
  });

  it("matches subpaths", () => {
    const usage = analyzeSource(`import { x } from "${CODING}/dist/core/sdk.js";`, "sample.ts");

    expect(usage.imports.map((item) => item.specifier)).toEqual([`${CODING}/dist/core/sdk.js`]);
    expect(usage.valueImport).toBe(true);
  });

  it.each([
    ["a type-only import", `import type { Agent } from "${CORE}";`, "sample.ts", false],
    [
      "only inline type specifiers",
      `import {\n  type Agent,\n  type AgentTool,\n} from "${CORE}";`,
      "sample.ts",
      false,
    ],
    [
      "a mixed named import",
      `import { type Agent, createAgent } from "${CORE}";`,
      "sample.ts",
      true,
    ],
    ["a default import", `import Agent, { type AgentTool } from "${CORE}";`, "sample.ts", true],
    ["a namespace import", `import * as core from "${CORE}";`, "sample.ts", true],
    ["a side-effect import", `import "${CODING}";`, "sample.ts", true],
    ["a dynamic import", `const module = await import("${CODING}");`, "sample.ts", true],
    ["a require call", `const module = require("${CODING}");`, "sample.mjs", true],
    ["a star re-export", `export * from "${CORE}";`, "sample.ts", true],
    ["a value re-export", `export { createAgentSession } from "${CODING}";`, "sample.ts", true],
    ["a type re-export", `export type { AgentSession } from "${CODING}";`, "sample.ts", false],
    [
      "inline type re-exports",
      `export { type AgentSession } from "${CODING}";`,
      "sample.ts",
      false,
    ],
    ["an import type node", `type Store = import("${CODING}").SessionManager;`, "sample.ts", false],
  ])("tells a runtime import from a type-only one: %s", (_name, source, fileName, valueImport) => {
    expect(analyzeSource(source, fileName).valueImport).toBe(valueImport);
  });

  it("sees a SessionManager reference and a loop-layer mock", () => {
    const usage = analyzeSource(
      `vi.mock("${CODING}", () => ({}));\nconst open = (manager: SessionManager) => manager;`,
      "sample.test.ts",
    );

    expect(usage.referencesSessionManager).toBe(true);
    expect(usage.mocksLoopLayer).toBe(true);
  });
});

describe("summarizeUsage", () => {
  it("sorts every file into the gates that count it", () => {
    const summary = summarizeUsage([
      entry("src/gateway/sessions.ts", {
        ...valueUse(CODING),
        referencesSessionManager: true,
      }),
      // The pi path: counted by no gate.
      entry("src/agents/pi-embedded-runner/run/attempt.ts", valueUse(CODING)),
      entry("src/agent-engine/type-compat.ts", typeUse(CORE)),
      entry("extensions/foo/src/bar.ts", typeUse(CORE)),
      entry("src/agents/tool.ts", valueUse(CORE)),
      // A test helper is test code for the production gates, source for the import gate.
      entry("src/gateway/server-methods/chat.test-helpers.ts", valueUse(CODING)),
      // Under test/, only a test-like name is excluded from the production gates.
      entry("test/helpers/eval/sample-driver.ts", valueUse(CORE)),
      entry("src/agents/x.test.ts", { mocksLoopLayer: true }),
    ]);

    const expected = gates();
    expected.sessionManagerOutsideRunner = ["src/gateway/sessions.ts"];
    expected.valueImportsOutsideRunner = [
      "src/agents/tool.ts",
      "src/gateway/sessions.ts",
      "test/helpers/eval/sample-driver.ts",
    ];
    expected.importingFilesOutsidePiPath = [
      "extensions/foo/src/bar.ts",
      "src/agents/tool.ts",
      "src/gateway/server-methods/chat.test-helpers.ts",
      "src/gateway/sessions.ts",
      "test/helpers/eval/sample-driver.ts",
    ];
    expected.mockingTestFiles = ["src/agents/x.test.ts"];

    expect(summary.files).toEqual(expected);
    expect(summary.counters).toEqual({
      sessionManagerOutsideRunner: 1,
      valueImportsOutsideRunner: 3,
      importingFilesOutsidePiPath: 5,
      mockingTestFiles: 1,
    });
  });
});

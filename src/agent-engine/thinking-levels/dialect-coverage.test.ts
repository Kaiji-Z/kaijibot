/**
 * Goal criterion 4: "新增带思考控制的插件但未登记 → 测试红" — a bundled
 * extension that declares thinking control (a `thinkingLevelMap` in its
 * source) must be registered in dialects.ts with a dialect the byte-level
 * fixtures pin. This test walks the repo's extensions/ tree, so it runs in
 * CI where the checkout is present.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROVIDER_DIALECTS, WIRED_DIALECTS } from "./dialects.js";

const repoRoot = process.cwd();
const extensionsRoot = join(repoRoot, "extensions");

function listTsFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "dist" || entry.name === "node_modules") {
        continue;
      }
      out.push(...listTsFiles(full));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** extension dir name → the api dialect from its plugin manifest. */
function findThinkingControlExtensions(): Map<string, string> {
  const found = new Map<string, string>();
  if (!existsSync(extensionsRoot)) {
    return found;
  }
  for (const entry of readdirSync(extensionsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const extDir = join(extensionsRoot, entry.name);
    const manifestPath = join(extDir, "kaijibot.plugin.json");
    if (!existsSync(manifestPath)) {
      continue;
    }
    // Extensions keep their sources at the root or under src/; skip nothing
    // but dist and tests so root-level definitions (zai's model-definitions.ts)
    // are seen too.
    const declaresThinkingControl = listTsFiles(extDir).some((file) =>
      readFileSync(file, "utf8").includes("thinkingLevelMap"),
    );
    if (!declaresThinkingControl) {
      continue;
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      modelCatalog?: { providers?: Record<string, { api?: string }> };
    };
    const api =
      manifest.modelCatalog?.providers?.[entry.name]?.api ??
      Object.values(manifest.modelCatalog?.providers ?? {})[0]?.api ??
      "unknown";
    found.set(entry.name, api);
  }
  return found;
}

describe("thinking-control dialect coverage (unregistered plugin turns red)", () => {
  it("registers every bundled extension that declares thinking control", () => {
    const declared = findThinkingControlExtensions();
    // The scan itself must find the known thinking-controlling extensions —
    // otherwise a rename/manifest change silently disabled this check.
    expect(declared.has("zai")).toBe(true);
    for (const [provider] of declared) {
      expect(
        provider in PROVIDER_DIALECTS,
        `extension "${provider}" declares thinking control but has no dialect registered in src/agent-engine/thinking-levels/dialects.ts — add it and pin its wire format in dialect-fixtures.test.ts`,
      ).toBe(true);
    }
  });

  it("maps every registered provider to a dialect the fixtures pin", () => {
    for (const [, dialect] of Object.entries(PROVIDER_DIALECTS)) {
      expect(
        (WIRED_DIALECTS as readonly string[]).includes(dialect),
        `dialect "${dialect}" is registered for a provider but has no byte-level fixture — add it to dialect-fixtures.test.ts`,
      ).toBe(true);
    }
  });

  it("keeps the openai-completions family on the openai-style dialect", () => {
    // Every manifest whose provider entry says openai-completions (zai
    // excepted — it declares its own thinking format) shares one wire shape.
    const declared = findThinkingControlExtensions();
    for (const [provider, api] of declared) {
      if (api === "openai-completions" && provider !== "zai") {
        expect(PROVIDER_DIALECTS[provider]).toBe("openai-style");
      }
    }
  });
});

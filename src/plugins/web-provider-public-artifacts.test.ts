import { describe, expect, it } from "vitest";
import { resolveManifestContractPluginIds } from "./manifest-registry.js";
import {
  hasBundledWebFetchProviderPublicArtifact,
  hasBundledWebSearchProviderPublicArtifact,
} from "./web-provider-public-artifacts.explicit.js";

// The Firecrawl plugin (extensions/firecrawl) declares `webFetchProviders`, so the guarded
// branch below runs; if the last bundled web-fetch provider is ever dropped again, the
// skipIf goes dormant until one returns.
const bundledWebFetchProviderIds = resolveManifestContractPluginIds({
  contract: "webFetchProviders",
  origin: "bundled",
});

describe("web provider public artifacts", () => {
  it("has a public artifact for every bundled web search provider declared in manifests", () => {
    const pluginIds = resolveManifestContractPluginIds({
      contract: "webSearchProviders",
      origin: "bundled",
    });

    expect(pluginIds).not.toHaveLength(0);
    for (const pluginId of pluginIds) {
      expect(hasBundledWebSearchProviderPublicArtifact(pluginId)).toBe(true);
    }
  });

  it.skipIf(bundledWebFetchProviderIds.length === 0)(
    "has a public artifact for every bundled web fetch provider declared in manifests",
    () => {
      expect(bundledWebFetchProviderIds).not.toHaveLength(0);
      for (const pluginId of bundledWebFetchProviderIds) {
        expect(hasBundledWebFetchProviderPublicArtifact(pluginId)).toBe(true);
      }
    },
  );
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelCatalogEntry } from "./model-catalog.js";
import { applyModelsDevImageInput, resolveModelsDevInputForModel } from "./model-discovery-live.js";
import {
  readModelsDevInputForModel,
  resetModelsDevCacheForTest,
  writeModelsDevDiskCache,
  type ModelsDevCatalog,
} from "./model-discovery-modelsdev.js";

const DAY = 24 * 60 * 60 * 1000;

// "shared-model" exists under two providers with opposite image support, and
// models.dev also lists a model no bundled catalog knows.
const CATALOG: ModelsDevCatalog = {
  zai: {
    id: "zai",
    models: {
      "glm-5.3": { id: "glm-5.3", modalities: { input: ["text"] } },
      "glm-5.3-flash": { id: "glm-5.3-flash", modalities: { input: ["text", "image", "pdf"] } },
    },
  },
  deepseek: {
    id: "deepseek",
    models: {
      "shared-model": { id: "shared-model", modalities: { input: ["text", "image"] } },
      "deepseek-v4-pro": { id: "deepseek-v4-pro", attachment: false },
    },
  },
  custom: {
    id: "custom",
    models: {
      "shared-model": { id: "shared-model", modalities: { input: ["text"] } },
    },
  },
};

describe("models.dev input modalities for runtime image-input decisions", () => {
  let tempDir: string;
  let cachePath: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "kb-modelsdev-input-"));
    cachePath = path.join(tempDir, "models-dev.json");
    resetModelsDevCacheForTest();
  });

  afterEach(() => {
    resetModelsDevCacheForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });

  describe("readModelsDevInputForModel", () => {
    it("returns the input the provider's own model records", async () => {
      await writeModelsDevDiskCache(cachePath, CATALOG);
      await expect(
        readModelsDevInputForModel({ provider: "zai", modelId: "glm-5.3-flash", cachePath }),
      ).resolves.toEqual(["text", "image", "document"]);
      await expect(
        readModelsDevInputForModel({ provider: "ZAI", modelId: "GLM-5.3", cachePath }),
      ).resolves.toEqual(["text"]);
      await expect(
        readModelsDevInputForModel({ provider: "custom", modelId: "shared-model", cachePath }),
      ).resolves.toEqual(["text"]);
    });

    it("never borrows another provider's same-named model", async () => {
      await writeModelsDevDiskCache(cachePath, CATALOG);
      // Not under zai at all.
      await expect(
        readModelsDevInputForModel({ provider: "zai", modelId: "shared-model", cachePath }),
      ).resolves.toBeUndefined();
      // Another provider's model id, and another provider's provider id.
      await expect(
        readModelsDevInputForModel({ provider: "unknown", modelId: "glm-5.3-flash", cachePath }),
      ).resolves.toBeUndefined();
    });

    it("is undefined without a cache file", async () => {
      await expect(
        readModelsDevInputForModel({ provider: "zai", modelId: "glm-5.3-flash", cachePath }),
      ).resolves.toBeUndefined();
    });

    it("parses the catalog once and reads it again after a day", async () => {
      const t0 = 1_700_000_000_000;
      await writeModelsDevDiskCache(cachePath, CATALOG);
      await expect(
        readModelsDevInputForModel({ provider: "zai", modelId: "glm-5.3", cachePath, now: t0 }),
      ).resolves.toEqual(["text"]);

      // The file changes upstream; the parsed catalog keeps serving until it ages out.
      const visionAddedUpstream: ModelsDevCatalog = {
        ...CATALOG,
        zai: {
          id: "zai",
          models: { "glm-5.3": { id: "glm-5.3", attachment: true } },
        },
      };
      await writeModelsDevDiskCache(cachePath, visionAddedUpstream);
      await expect(
        readModelsDevInputForModel({
          provider: "zai",
          modelId: "glm-5.3",
          cachePath,
          now: t0 + DAY / 2,
        }),
      ).resolves.toEqual(["text"]);
      await expect(
        readModelsDevInputForModel({
          provider: "zai",
          modelId: "glm-5.3",
          cachePath,
          now: t0 + 2 * DAY,
        }),
      ).resolves.toEqual(["text", "image"]);
    });

    it("looks again for a cache that was missing", async () => {
      const t0 = 1_700_000_000_000;
      await expect(
        readModelsDevInputForModel({ provider: "zai", modelId: "glm-5.3", cachePath, now: t0 }),
      ).resolves.toBeUndefined();
      await writeModelsDevDiskCache(cachePath, CATALOG);
      // A missing cache is not held for a day: live discovery fetches it.
      await expect(
        readModelsDevInputForModel({
          provider: "zai",
          modelId: "glm-5.3",
          cachePath,
          now: t0 + 6 * 60 * 1000,
        }),
      ).resolves.toEqual(["text"]);
    });
  });

  describe("resolveModelsDevInputForModel", () => {
    it("serves the agent's own cache", async () => {
      await writeModelsDevDiskCache(path.join(tempDir, "cache", "models-dev.json"), CATALOG);
      await expect(
        resolveModelsDevInputForModel({
          provider: "deepseek",
          modelId: "shared-model",
          agentDir: tempDir,
          env: {},
        }),
      ).resolves.toEqual(["text", "image"]);
    });

    it("stays off in a test run and behind the live-discovery switch", async () => {
      // The agent's own cache: the gate applies when no file is named.
      await writeModelsDevDiskCache(path.join(tempDir, "cache", "models-dev.json"), CATALOG);
      const params = { provider: "deepseek", modelId: "shared-model", agentDir: tempDir };
      await expect(
        resolveModelsDevInputForModel({ ...params, env: { VITEST: "true" } }),
      ).resolves.toBeUndefined();
      await expect(
        resolveModelsDevInputForModel({
          ...params,
          env: { KAIJIBOT_DISABLE_LIVE_MODEL_DISCOVERY: "1" },
        }),
      ).resolves.toBeUndefined();
      // A test that names the file to read opts in on purpose.
      await writeModelsDevDiskCache(cachePath, CATALOG);
      await expect(
        resolveModelsDevInputForModel({ ...params, env: { VITEST: "true" }, cachePath }),
      ).resolves.toEqual(["text", "image"]);
    });
  });

  describe("applyModelsDevImageInput", () => {
    it("gives text-only entries the image input models.dev records, and nothing more", async () => {
      await writeModelsDevDiskCache(cachePath, CATALOG);
      const declaredImage: ModelCatalogEntry = {
        id: "glm-4.6v",
        name: "GLM-4.6V",
        provider: "zai",
        input: ["text", "image"],
      };
      const learnsImage: ModelCatalogEntry = {
        id: "glm-5.3-flash",
        name: "Flash",
        provider: "zai",
        input: ["text"],
      };
      const noInput: ModelCatalogEntry = {
        id: "shared-model",
        name: "Shared",
        provider: "deepseek",
      };
      const staysText: ModelCatalogEntry = {
        id: "glm-5.3",
        name: "GLM-5.3",
        provider: "zai",
        input: ["text"],
      };
      const otherProvider: ModelCatalogEntry = {
        id: "shared-model",
        name: "Shared",
        provider: "custom",
        input: ["text"],
      };
      const unknownModel: ModelCatalogEntry = {
        id: "not-listed",
        name: "?",
        provider: "zai",
        input: ["text"],
      };
      const entries = [declaredImage, learnsImage, noInput, staysText, otherProvider, unknownModel];

      await expect(
        applyModelsDevImageInput({ models: entries, agentDir: tempDir, cachePath }),
      ).resolves.toBe(2);
      expect(learnsImage.input).toEqual(["text", "image"]);
      expect(noInput.input).toEqual(["text", "image"]);
      // A declared image input is never withdrawn, a text-only record adds nothing,
      // and a same-named model under another provider lends nothing.
      expect(declaredImage.input).toEqual(["text", "image"]);
      expect(staysText.input).toEqual(["text"]);
      expect(otherProvider.input).toEqual(["text"]);
      expect(unknownModel.input).toEqual(["text"]);
    });

    it("changes nothing in a test run or behind the live-discovery switch", async () => {
      // The agent's own cache: the gate applies when no file is named.
      await writeModelsDevDiskCache(path.join(tempDir, "cache", "models-dev.json"), CATALOG);
      const entry: ModelCatalogEntry = {
        id: "glm-5.3-flash",
        name: "Flash",
        provider: "zai",
        input: ["text"],
      };
      await expect(
        applyModelsDevImageInput({
          models: [entry],
          agentDir: tempDir,
          env: { VITEST: "true" },
        }),
      ).resolves.toBe(0);
      await expect(
        applyModelsDevImageInput({
          models: [entry],
          agentDir: tempDir,
          env: { KAIJIBOT_DISABLE_LIVE_MODEL_DISCOVERY: "1" },
        }),
      ).resolves.toBe(0);
      expect(entry.input).toEqual(["text"]);
    });
  });
});

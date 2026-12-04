import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getCachedVisionCapability,
  isImageInputUnsupportedError,
  recordVisionCapability,
  resetVisionCapabilityCacheForTest,
  resolveEffectiveVisionCapability,
} from "./vision-capability.js";

// What api.z.ai answered glm-5.3 when it was sent an image block (2026-12-04).
const ZAI_TEXT_ONLY_REJECTION =
  '{"error":{"code":"1210","message":"messages.content.type is invalid, allowed values: [\'text\']"}}';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("isImageInputUnsupportedError", () => {
  it("recognizes the Z.AI rejection that states text is the only allowed content type", () => {
    expect(isImageInputUnsupportedError(ZAI_TEXT_ONLY_REJECTION)).toBe(true);
    expect(isImageInputUnsupportedError(`HTTP 400: ${ZAI_TEXT_ONLY_REJECTION}`)).toBe(true);
  });

  it.each([
    "image_url is not supported in this model",
    "This model does not support image inputs",
    "unsupported content type: image",
    "unknown variant `image_url`, expected one of `text`",
  ])("recognizes a provider naming image content as unsupported: %s", (message) => {
    expect(isImageInputUnsupportedError(message)).toBe(true);
  });

  it.each([
    // The model does take images; the request used a content type it did not know.
    "messages.content.type is invalid, allowed values: ['text', 'image_url']",
    // Z.AI's 1210 is a generic parameter error; it says nothing about images here.
    '{"error":{"code":"1210","message":"invalid request"}}',
    "429 Too Many Requests",
    "401 Unauthorized: invalid API key",
    "503 Service Unavailable",
    "Request timed out after 30000ms",
    "400 Bad Request: invalid JSON",
    "image is too large: max 20MB per image",
    "messages.content is invalid",
  ])("never reads another failure as an image-capability verdict: %s", (message) => {
    expect(isImageInputUnsupportedError(message)).toBe(false);
  });

  it("returns false when there is no message", () => {
    expect(isImageInputUnsupportedError(undefined)).toBe(false);
    expect(isImageInputUnsupportedError("")).toBe(false);
  });
});

describe("vision capability cache", () => {
  let tempDir: string;
  let cacheFile: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "kb-vision-cap-"));
    cacheFile = path.join(tempDir, "vision-capabilities.json");
    resetVisionCapabilityCacheForTest(cacheFile);
  });

  afterEach(() => {
    resetVisionCapabilityCacheForTest(null);
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function waitForFile(): Promise<void> {
    await vi.waitFor(() => {
      expect(existsSync(cacheFile)).toBe(true);
    });
  }

  it("knows nothing before a request has shown something", () => {
    expect(getCachedVisionCapability("zai", "glm-5.3-flash")).toBeUndefined();
  });

  it("keeps a verdict in memory and persists it for the next process", async () => {
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3",
      supportsImage: false,
      reason: "runtime-unsupported-error",
    });
    expect(getCachedVisionCapability("zai", "glm-5.3")).toBe(false);
    await waitForFile();

    // A fresh process: memory is empty, the file is what was learned.
    resetVisionCapabilityCacheForTest(cacheFile);
    expect(getCachedVisionCapability("zai", "glm-5.3")).toBe(false);
    expect(getCachedVisionCapability("ZAI", "GLM-5.3")).toBe(false);
  });

  it("does not drop a verdict another process wrote in between", async () => {
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3",
      supportsImage: false,
      reason: "runtime-unsupported-error",
      now: 1_000,
    });
    await waitForFile();

    // Another process recorded a different model since this process last read the file.
    const onDisk = JSON.parse(readFileSync(cacheFile, "utf8")) as {
      entries: Record<string, unknown>;
    };
    onDisk.entries["deepseek::deepseek-v4-flash"] = {
      supportsImage: true,
      updatedAt: 2_000,
      reason: "runtime-success",
    };
    writeFileSync(cacheFile, JSON.stringify(onDisk));

    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      supportsImage: true,
      reason: "runtime-success",
      now: 3_000,
    });
    await vi.waitFor(() => {
      const merged = JSON.parse(readFileSync(cacheFile, "utf8")) as {
        entries: Record<string, { supportsImage: boolean }>;
      };
      expect(merged.entries["deepseek::deepseek-v4-flash"]?.supportsImage).toBe(true);
      expect(merged.entries["zai::glm-5.3-flash"]?.supportsImage).toBe(true);
      expect(merged.entries["zai::glm-5.3"]?.supportsImage).toBe(false);
    });
  });

  it("re-tests a rejection after 7 days but trusts a success for 30", async () => {
    const t0 = 1_700_000_000_000;
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3",
      supportsImage: false,
      reason: "runtime-unsupported-error",
      now: t0,
    });
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      supportsImage: true,
      reason: "runtime-success",
      now: t0,
    });
    expect(getCachedVisionCapability("zai", "glm-5.3", t0 + 6 * DAY)).toBe(false);
    expect(getCachedVisionCapability("zai", "glm-5.3", t0 + 8 * DAY)).toBeUndefined();
    expect(getCachedVisionCapability("zai", "glm-5.3-flash", t0 + 29 * DAY)).toBe(true);
    expect(getCachedVisionCapability("zai", "glm-5.3-flash", t0 + 31 * DAY)).toBeUndefined();
  });

  it("rewrites an unchanged verdict at most once an hour", async () => {
    const t0 = 1_700_000_000_000;
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      supportsImage: true,
      reason: "runtime-success",
      now: t0,
    });
    await waitForFile();

    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      supportsImage: true,
      reason: "runtime-success",
      now: t0 + 30 * 60 * 1000,
    });
    let onDisk = JSON.parse(readFileSync(cacheFile, "utf8")) as {
      entries: Record<string, { updatedAt: number }>;
    };
    expect(onDisk.entries["zai::glm-5.3-flash"]?.updatedAt).toBe(t0);

    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3-flash",
      supportsImage: true,
      reason: "runtime-success",
      now: t0 + 2 * HOUR,
    });
    await vi.waitFor(() => {
      onDisk = JSON.parse(readFileSync(cacheFile, "utf8")) as {
        entries: Record<string, { updatedAt: number }>;
      };
      expect(onDisk.entries["zai::glm-5.3-flash"]?.updatedAt).toBe(t0 + 2 * HOUR);
    });
  });

  it("records and reads nothing when a test sets no cache path", () => {
    resetVisionCapabilityCacheForTest(null);
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3",
      supportsImage: false,
      reason: "runtime-unsupported-error",
    });
    expect(getCachedVisionCapability("zai", "glm-5.3")).toBeUndefined();
    expect(existsSync(cacheFile)).toBe(false);
  });

  it("records nothing with visionDiscovery switched off", () => {
    const discoveryOff = { agents: { defaults: { visionDiscovery: false } } };
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3",
      supportsImage: false,
      reason: "runtime-unsupported-error",
      cfg: discoveryOff,
    });
    expect(getCachedVisionCapability("zai", "glm-5.3")).toBeUndefined();
    expect(existsSync(cacheFile)).toBe(false);
  });
});

describe("resolveEffectiveVisionCapability", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "kb-vision-cap-"));
    resetVisionCapabilityCacheForTest(path.join(tempDir, "vision-capabilities.json"));
  });

  afterEach(() => {
    resetVisionCapabilityCacheForTest(null);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("honors agents.defaults.nativeVision: false above every other signal", () => {
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.4",
      supportsImage: true,
      reason: "runtime-success",
    });
    expect(
      resolveEffectiveVisionCapability({
        provider: "zai",
        modelId: "glm-5.4",
        declaredInput: ["text", "image"],
        modelsDevInput: ["text", "image"],
        cfg: { agents: { defaults: { nativeVision: false } } },
      }),
    ).toBe(false);
  });

  it("follows the declared input when nothing was learned and models.dev adds nothing", () => {
    expect(
      resolveEffectiveVisionCapability({
        provider: "zai",
        modelId: "glm-5.3-flash",
        declaredInput: ["text", "image"],
      }),
    ).toBe(true);
    expect(
      resolveEffectiveVisionCapability({
        provider: "zai",
        modelId: "glm-5.3",
        declaredInput: ["text"],
      }),
    ).toBe(false);
    expect(
      resolveEffectiveVisionCapability({
        provider: "custom",
        modelId: "m",
        declaredInput: undefined,
      }),
    ).toBe(false);
  });

  it("lets a verdict learned from real requests override the declaration both ways", () => {
    recordVisionCapability({
      provider: "deepseek",
      modelId: "deepseek-v4-flash",
      supportsImage: true,
      reason: "runtime-success",
    });
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3",
      supportsImage: false,
      reason: "runtime-unsupported-error",
    });
    expect(
      resolveEffectiveVisionCapability({
        provider: "deepseek",
        modelId: "deepseek-v4-flash",
        declaredInput: ["text"],
      }),
    ).toBe(true);
    expect(
      resolveEffectiveVisionCapability({
        provider: "zai",
        modelId: "glm-5.3",
        declaredInput: ["text", "image"],
      }),
    ).toBe(false);
  });

  it("upgrades a text-only declaration with the input models.dev records", () => {
    expect(
      resolveEffectiveVisionCapability({
        provider: "deepseek",
        modelId: "deepseek-v4-flash",
        declaredInput: ["text"],
        modelsDevInput: ["text", "image"],
      }),
    ).toBe(true);
  });

  it("never lets models.dev withdraw an image input the model declares", () => {
    expect(
      resolveEffectiveVisionCapability({
        provider: "zai",
        modelId: "glm-5.3-flash",
        declaredInput: ["text", "image"],
        modelsDevInput: ["text"],
      }),
    ).toBe(true);
  });

  it("ranks a learned verdict above models.dev", () => {
    recordVisionCapability({
      provider: "deepseek",
      modelId: "deepseek-v4-flash",
      supportsImage: false,
      reason: "runtime-unsupported-error",
    });
    expect(
      resolveEffectiveVisionCapability({
        provider: "deepseek",
        modelId: "deepseek-v4-flash",
        declaredInput: ["text"],
        modelsDevInput: ["text", "image"],
      }),
    ).toBe(false);
  });

  it("leaves the route to the declaration with visionDiscovery switched off", async () => {
    recordVisionCapability({
      provider: "deepseek",
      modelId: "deepseek-v4-flash",
      supportsImage: true,
      reason: "runtime-success",
    });
    recordVisionCapability({
      provider: "zai",
      modelId: "glm-5.3",
      supportsImage: false,
      reason: "runtime-unsupported-error",
    });
    await vi.waitFor(() => {
      expect(existsSync(path.join(tempDir, "vision-capabilities.json"))).toBe(true);
    });
    const discoveryOff = { agents: { defaults: { visionDiscovery: false } } };

    // Neither a learned verdict nor models.dev moves a model off its declared route.
    expect(
      resolveEffectiveVisionCapability({
        provider: "deepseek",
        modelId: "deepseek-v4-flash",
        declaredInput: ["text"],
        modelsDevInput: ["text", "image"],
        cfg: discoveryOff,
      }),
    ).toBe(false);
    expect(
      resolveEffectiveVisionCapability({
        provider: "zai",
        modelId: "glm-5.3",
        declaredInput: ["text", "image"],
        cfg: discoveryOff,
      }),
    ).toBe(true);
  });
});

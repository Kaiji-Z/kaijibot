import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KaijiBotConfig } from "../../config/config.js";
import { makeAttemptResult } from "./run.overflow-compaction.fixture.js";
import {
  loadRunOverflowCompactionHarness,
  mockedRunEmbeddedAttempt,
  overflowBaseRunParams,
  resetRunOverflowCompactionHarnessMocks,
} from "./run.overflow-compaction.harness.js";
import type { EmbeddedRunAttemptResult } from "./run/types.js";

type VisionCapabilityModule = typeof import("../../media-understanding/vision-capability.js");

// What api.z.ai answered glm-5.3 when it was sent an image block (2026-12-04).
const ZAI_TEXT_ONLY_REJECTION =
  '{"error":{"code":"1210","message":"messages.content.type is invalid, allowed values: [\'text\']"}}';

// 1x1 transparent PNG.
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const MODEL = "glm-5.3";
const PROVIDER = "zai";
const DECLARED_INPUT = ["text", "image"];

type AttemptParams = { model: { input?: string[] }; images?: unknown[] };
type ModelResolution = Awaited<ReturnType<typeof import("./model.js").resolveModelAsync>>;

let runEmbeddedPiAgent: typeof import("./run.js").runEmbeddedPiAgent;
let resolveModelAsync: typeof import("./model.js").resolveModelAsync;
/**
 * Loaded after the harness, which resets the module registry before it imports
 * the runner: this is the very module instance the runner records into.
 */
let visionCapability: VisionCapabilityModule;

/** A model whose bundled declaration offers images. */
function declaredVisionModel(): ModelResolution {
  return {
    model: {
      id: MODEL,
      name: "GLM-5.3",
      provider: PROVIDER,
      api: "openai-completions",
      baseUrl: "https://api.z.ai/api/coding/paas/v4",
      reasoning: true,
      input: DECLARED_INPUT,
      contextWindow: 200_000,
      maxTokens: 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    } as unknown as ModelResolution["model"],
    authStorage: { setRuntimeApiKey: vi.fn() } as unknown as ModelResolution["authStorage"],
    modelRegistry: {} as ModelResolution["modelRegistry"],
  };
}

function failedWith(
  errorMessage: string,
  overrides: Partial<EmbeddedRunAttemptResult> = {},
): EmbeddedRunAttemptResult {
  return makeAttemptResult({
    assistantTexts: [],
    promptImageCount: 1,
    lastAssistant: {
      stopReason: "error",
      errorMessage,
      provider: PROVIDER,
      model: MODEL,
      content: [],
    } as unknown as EmbeddedRunAttemptResult["lastAssistant"],
    ...overrides,
  });
}

function answered(overrides: Partial<EmbeddedRunAttemptResult> = {}): EmbeddedRunAttemptResult {
  return makeAttemptResult({
    lastAssistant: {
      stopReason: "stop",
      provider: PROVIDER,
      model: MODEL,
      content: [{ type: "text", text: "Hello!" }],
    } as unknown as EmbeddedRunAttemptResult["lastAssistant"],
    ...overrides,
  });
}

/** The `input` the run handed the attempt model, for every attempt so far. */
function offeredInputs(): string[][] {
  return mockedRunEmbeddedAttempt.mock.calls.map(
    (call) => (call[0] as AttemptParams).model.input ?? [],
  );
}

function imageRun(runId: string, config?: KaijiBotConfig) {
  return {
    ...overflowBaseRunParams,
    runId,
    provider: PROVIDER,
    model: MODEL,
    images: [{ type: "image" as const, data: PNG_1X1_BASE64, mimeType: "image/png" }],
    ...(config ? { config } : {}),
  };
}

const DISCOVERY_OFF = {
  agents: { defaults: { visionDiscovery: false } },
} as KaijiBotConfig;

describe("runEmbeddedPiAgent — image input a model turns out not to take", () => {
  let cacheDir: string;
  let cacheFile: string;

  beforeAll(async () => {
    ({ runEmbeddedPiAgent } = await loadRunOverflowCompactionHarness());
    ({ resolveModelAsync } = await import("./model.js"));
    visionCapability = await import("../../media-understanding/vision-capability.js");
  });

  beforeEach(() => {
    resetRunOverflowCompactionHarnessMocks();
    vi.mocked(resolveModelAsync).mockResolvedValue(declaredVisionModel());
    // Any attempt that is not scripted for a test answers normally, the way the
    // run loop's own retries expect.
    mockedRunEmbeddedAttempt.mockResolvedValue(answered());
    cacheDir = mkdtempSync(path.join(tmpdir(), "kb-vision-fallback-"));
    cacheFile = path.join(cacheDir, "vision-capabilities.json");
    visionCapability.resetVisionCapabilityCacheForTest(cacheFile);
  });

  afterEach(async () => {
    // Let a queued cache write land before its directory goes away.
    await vi.waitFor(() => {
      expect(
        visionCapability.getCachedVisionCapability(PROVIDER, MODEL) === undefined ||
          existsSync(cacheFile),
      ).toBe(true);
    });
    visionCapability.resetVisionCapabilityCacheForTest(null);
    rmSync(cacheDir, { recursive: true, force: true });
  });

  function learnedVerdict(): boolean | undefined {
    return visionCapability.getCachedVisionCapability(PROVIDER, MODEL);
  }

  it("runs the prompt again on the described-image route and remembers the rejection", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(failedWith(ZAI_TEXT_ONLY_REJECTION));

    await runEmbeddedPiAgent(imageRun("run-vision-fallback"));

    const inputs = offeredInputs();
    expect(inputs.length, "attempts").toBeGreaterThanOrEqual(2);
    // The first attempt offered images; nothing after the rejection did.
    expect(inputs[0]).toEqual(DECLARED_INPUT);
    expect(inputs.slice(1).filter((input) => input.includes("image"))).toHaveLength(0);
    expect(learnedVerdict()).toBe(false);
  });

  it("starts the next run on the described-image route", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(failedWith(ZAI_TEXT_ONLY_REJECTION));
    await runEmbeddedPiAgent(imageRun("run-vision-fallback"));

    const callsBefore = mockedRunEmbeddedAttempt.mock.calls.length;
    await runEmbeddedPiAgent(imageRun("run-after-rejection"));

    const laterInputs = offeredInputs().slice(callsBefore);
    expect(laterInputs.length).toBeGreaterThan(0);
    expect(laterInputs.filter((input) => input.includes("image"))).toHaveLength(0);
    expect(learnedVerdict()).toBe(false);
  });

  it("remembers a model that took native image blocks", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(answered({ promptImageCount: 1 }));

    await runEmbeddedPiAgent(imageRun("run-vision-accepted"));

    expect(learnedVerdict()).toBe(true);
  });

  it("remembers the rejection but keeps images on once the attempt already did something", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(
      failedWith(ZAI_TEXT_ONLY_REJECTION, { toolMetas: [{ toolName: "bash", meta: "ls" }] }),
    );

    await runEmbeddedPiAgent(imageRun("run-vision-rejected-after-tool"));

    // Nothing was run again on the described-image route: every attempt offered images.
    const inputs = offeredInputs();
    expect(inputs.filter((input) => input.includes("image"))).toHaveLength(inputs.length);
    expect(learnedVerdict()).toBe(false);
  });

  it("learns nothing from a rejection of a request that carried no image blocks", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(
      failedWith(ZAI_TEXT_ONLY_REJECTION, { promptImageCount: undefined }),
    );

    await runEmbeddedPiAgent(imageRun("run-no-image-blocks"));

    const inputs = offeredInputs();
    expect(inputs.filter((input) => input.includes("image"))).toHaveLength(inputs.length);
    expect(learnedVerdict()).toBeUndefined();
  });

  it("does not take another failure for an image rejection", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(failedWith("429 Too Many Requests"));

    await runEmbeddedPiAgent(imageRun("run-rate-limited"));

    const inputs = offeredInputs();
    expect(inputs.filter((input) => input.includes("image"))).toHaveLength(inputs.length);
    expect(learnedVerdict()).toBeUndefined();
  });

  it("with visionDiscovery off, a rejection is neither remembered nor retried", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(failedWith(ZAI_TEXT_ONLY_REJECTION));

    await runEmbeddedPiAgent(imageRun("run-vision-discovery-off", DISCOVERY_OFF));

    // The declaration alone decides, as before the discovery existed.
    const inputs = offeredInputs();
    expect(inputs.filter((input) => input.includes("image"))).toHaveLength(inputs.length);
    expect(learnedVerdict()).toBeUndefined();
    expect(existsSync(cacheFile)).toBe(false);
  });

  it("with visionDiscovery off, a model that took images is not remembered either", async () => {
    mockedRunEmbeddedAttempt.mockResolvedValueOnce(answered({ promptImageCount: 1 }));

    await runEmbeddedPiAgent(imageRun("run-vision-learn-off", DISCOVERY_OFF));

    expect(learnedVerdict()).toBeUndefined();
    expect(existsSync(cacheFile)).toBe(false);
  });
});

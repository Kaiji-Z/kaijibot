import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KaijiBotConfig } from "../../config/config.js";
import { resetVisionCapabilityCacheForTest } from "../../media-understanding/vision-capability.js";
import { makeAttemptResult } from "./run.overflow-compaction.fixture.js";
import {
  loadRunOverflowCompactionHarness,
  mockedRunEmbeddedAttempt,
  overflowBaseRunParams,
  resetRunOverflowCompactionHarnessMocks,
} from "./run.overflow-compaction.harness.js";

const MODEL = "glm-5.3-flash";
const PROVIDER = "zai";

type AttemptParams = { model: { input?: string[] }; images?: unknown[] };
type ModelResolution = Awaited<ReturnType<typeof import("./model.js").resolveModelAsync>>;

const resolveModelsDevInputForModel =
  vi.fn<(params: unknown) => Promise<readonly string[] | undefined>>();

function declaredModel(input: string[]): ModelResolution {
  return {
    model: {
      id: MODEL,
      name: "GLM-5.3 Flash",
      provider: PROVIDER,
      api: "openai-completions",
      baseUrl: "https://api.z.ai/api/coding/paas/v4",
      reasoning: true,
      input,
      contextWindow: 200_000,
      maxTokens: 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    } as unknown as ModelResolution["model"],
    authStorage: { setRuntimeApiKey: vi.fn() } as unknown as ModelResolution["authStorage"],
    modelRegistry: {} as ModelResolution["modelRegistry"],
  };
}

function attemptParams(call: unknown[]): AttemptParams {
  return call[0] as AttemptParams;
}

/** The run names the model it resolved; the verdict and the hint key on it. */
const base = { ...overflowBaseRunParams, provider: PROVIDER, model: MODEL };
const INLINE_IMAGE = { type: "image" as const, data: "AAAA", mimeType: "image/png" };

const DISCOVERY_OFF = {
  agents: { defaults: { visionDiscovery: false } },
} as KaijiBotConfig;

describe("runEmbeddedPiAgent — the image input models.dev records", () => {
  let runEmbeddedPiAgent: typeof import("./run.js").runEmbeddedPiAgent;
  let resolveModelAsync: typeof import("./model.js").resolveModelAsync;

  beforeAll(async () => {
    vi.doMock("../model-discovery-live.runtime.js", () => ({ resolveModelsDevInputForModel }));
    ({ runEmbeddedPiAgent } = await loadRunOverflowCompactionHarness());
    ({ resolveModelAsync } = await import("./model.js"));
  });

  beforeEach(() => {
    resetRunOverflowCompactionHarnessMocks();
    resolveModelsDevInputForModel.mockReset();
    resolveModelsDevInputForModel.mockResolvedValue(undefined);
    // Nothing learned from real requests: models.dev is the only other signal.
    resetVisionCapabilityCacheForTest(null);
    vi.mocked(resolveModelAsync).mockResolvedValue(declaredModel(["text"]));
    mockedRunEmbeddedAttempt.mockResolvedValue(makeAttemptResult());
  });

  it("offers the images when models.dev records an image input the bundled declaration lacks", async () => {
    resolveModelsDevInputForModel.mockResolvedValue(["text", "image"]);

    await runEmbeddedPiAgent({ ...base, runId: "run-models-dev-image", images: [INLINE_IMAGE] });

    expect(resolveModelsDevInputForModel).toHaveBeenCalledWith({
      provider: PROVIDER,
      modelId: MODEL,
      agentDir: "/tmp/agent-dir",
      env: process.env,
    });
    expect(attemptParams(mockedRunEmbeddedAttempt.mock.calls[0]).model.input).toEqual([
      "text",
      "image",
    ]);
  });

  it("keeps the text-only declaration when models.dev records text only", async () => {
    resolveModelsDevInputForModel.mockResolvedValue(["text"]);

    await runEmbeddedPiAgent({ ...base, runId: "run-models-dev-text", images: [INLINE_IMAGE] });

    expect(attemptParams(mockedRunEmbeddedAttempt.mock.calls[0]).model.input).toEqual(["text"]);
  });

  it("does not consult models.dev when the declaration already answers", async () => {
    vi.mocked(resolveModelAsync).mockResolvedValue(declaredModel(["text", "image"]));

    await runEmbeddedPiAgent({ ...base, runId: "run-declared-vision", images: [INLINE_IMAGE] });

    expect(resolveModelsDevInputForModel).not.toHaveBeenCalled();
  });

  it("does not consult models.dev for a turn that carries no images", async () => {
    await runEmbeddedPiAgent({ ...base, runId: "run-no-images" });

    expect(resolveModelsDevInputForModel).not.toHaveBeenCalled();
    expect(attemptParams(mockedRunEmbeddedAttempt.mock.calls[0]).model.input).toEqual(["text"]);
  });

  it("does not consult models.dev with visionDiscovery off", async () => {
    resolveModelsDevInputForModel.mockResolvedValue(["text", "image"]);

    await runEmbeddedPiAgent({
      ...base,
      runId: "run-models-dev-off",
      images: [INLINE_IMAGE],
      config: DISCOVERY_OFF,
    });

    expect(resolveModelsDevInputForModel).not.toHaveBeenCalled();
    expect(attemptParams(mockedRunEmbeddedAttempt.mock.calls[0]).model.input).toEqual(["text"]);
  });
});

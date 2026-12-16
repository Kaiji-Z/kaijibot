import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { importFreshModule } from "../../../test/helpers/import-fresh.js";

async function withOpenRouterStateDir(run: (stateDir: string) => Promise<void>) {
  const stateDir = mkdtempSync(join(tmpdir(), "kaijibot-openrouter-capabilities-"));
  process.env.KAIJIBOT_STATE_DIR = stateDir;
  try {
    await run(stateDir);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
}

async function importOpenRouterModelCapabilities(scope: string) {
  return await importFreshModule<typeof import("./openrouter-model-capabilities.js")>(
    import.meta.url,
    `./openrouter-model-capabilities.js?scope=${scope}`,
  );
}

describe("openrouter-model-capabilities", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.KAIJIBOT_STATE_DIR;
  });

  it("uses top-level OpenRouter max token fields when top_provider is absent", async () => {
    await withOpenRouterStateDir(async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                data: [
                  {
                    id: "acme/top-level-max-completion",
                    name: "Top Level Max Completion",
                    architecture: { modality: "text+image->text" },
                    supported_parameters: ["reasoning"],
                    context_length: 65432,
                    max_completion_tokens: 12345,
                    pricing: { prompt: "0.000001", completion: "0.000002" },
                  },
                  {
                    id: "acme/top-level-max-output",
                    name: "Top Level Max Output",
                    modality: "text+image->text",
                    context_length: 54321,
                    max_output_tokens: 23456,
                    pricing: { prompt: "0.000003", completion: "0.000004" },
                  },
                ],
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            ),
        ),
      );

      const module = await importOpenRouterModelCapabilities("top-level-max-tokens");
      await module.loadOpenRouterModelCapabilities("acme/top-level-max-completion");

      expect(module.getOpenRouterModelCapabilities("acme/top-level-max-completion")).toMatchObject({
        input: ["text", "image"],
        reasoning: true,
        contextWindow: 65432,
        maxTokens: 12345,
      });
      expect(module.getOpenRouterModelCapabilities("acme/top-level-max-output")).toMatchObject({
        input: ["text", "image"],
        reasoning: false,
        contextWindow: 54321,
        maxTokens: 23456,
      });
    });
  });

  it("does not refetch immediately after an awaited miss for the same model id", async () => {
    await withOpenRouterStateDir(async () => {
      const fetchSpy = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: [
                {
                  id: "acme/known-model",
                  name: "Known Model",
                  architecture: { modality: "text->text" },
                  context_length: 1234,
                },
              ],
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
      );
      vi.stubGlobal("fetch", fetchSpy);

      const module = await importOpenRouterModelCapabilities("awaited-miss");
      await module.loadOpenRouterModelCapabilities("acme/missing-model");
      expect(module.getOpenRouterModelCapabilities("acme/missing-model")).toBeUndefined();
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      expect(module.getOpenRouterModelCapabilities("acme/missing-model")).toBeUndefined();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
  });
});

describe("openrouter reasoning declaration", () => {
  it("parses the catalog reasoning declaration", async () => {
    const { parseOpenRouterModel } = await importOpenRouterModelCapabilities("decl-parse");
    const caps = parseOpenRouterModel({
      id: "deepseek/deepseek-v4-pro",
      name: "DeepSeek: DeepSeek V4 Pro",
      supported_parameters: ["reasoning", "reasoning_effort"],
      reasoning: {
        mandatory: false,
        supported_efforts: ["xhigh", "high", "none"],
        default_effort: "high",
      },
    });
    expect(caps.reasoningDeclaration).toEqual({
      supportedEfforts: ["xhigh", "high", "none"],
      defaultEffort: "high",
    });
    expect(caps.reasoning).toBe(true);
  });

  it("keeps supported_efforts null as gateway-accepts-any and carries the flags", async () => {
    const { parseOpenRouterModel } = await importOpenRouterModelCapabilities("decl-null");
    const anyEffort = parseOpenRouterModel({
      id: "acme/null-efforts",
      supported_parameters: ["reasoning"],
      reasoning: { supported_efforts: null, mandatory: true },
    });
    expect(anyEffort.reasoningDeclaration).toEqual({ supportedEfforts: null, mandatory: true });

    const budgetOnly = parseOpenRouterModel({
      id: "acme/budget-only",
      supported_parameters: ["reasoning"],
      reasoning: { mandatory: false, default_enabled: true, supports_max_tokens: true },
    });
    expect(budgetOnly.reasoningDeclaration).toEqual({ supportsMaxTokens: true });
  });

  it("omits the declaration when the reasoning object is empty or missing", async () => {
    const { parseOpenRouterModel } = await importOpenRouterModelCapabilities("decl-empty");
    expect(
      parseOpenRouterModel({
        id: "acme/empty",
        supported_parameters: ["reasoning"],
        reasoning: { mandatory: false },
      }).reasoningDeclaration,
    ).toBeUndefined();
    expect(
      parseOpenRouterModel({ id: "acme/plain", supported_parameters: ["reasoning"] })
        .reasoningDeclaration,
    ).toBeUndefined();
  });

  it("gates the declaration lookup on the OpenRouter route", async () => {
    await withOpenRouterStateDir(async (stateDir) => {
      const cacheDir = join(stateDir, "cache");
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(
        join(cacheDir, "openrouter-models.json"),
        JSON.stringify({
          models: {
            "deepseek/deepseek-v4-pro": {
              name: "DeepSeek: DeepSeek V4 Pro",
              input: ["text"],
              reasoning: true,
              reasoningDeclaration: {
                supportedEfforts: ["xhigh", "high", "none"],
                defaultEffort: "high",
              },
              contextWindow: 128000,
              maxTokens: 8192,
            },
          },
        }),
        "utf-8",
      );
      const module = await importOpenRouterModelCapabilities("decl-gate");
      expect(
        module.resolveOpenRouterReasoningDeclaration({
          provider: "openrouter",
          modelId: "deepseek/deepseek-v4-pro",
        }),
      ).toEqual({ supportedEfforts: ["xhigh", "high", "none"], defaultEffort: "high" });
      expect(
        module.resolveOpenRouterReasoningDeclaration({
          provider: "zai",
          modelId: "deepseek/deepseek-v4-pro",
        }),
      ).toBeUndefined();
      expect(
        module.resolveOpenRouterReasoningDeclaration({
          provider: "acme",
          modelId: "deepseek/deepseek-v4-pro",
          baseUrl: "https://api.acme.example/v1",
        }),
      ).toBeUndefined();
    });
  });
});

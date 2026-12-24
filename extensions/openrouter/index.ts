import {
  definePluginEntry,
  type ProviderPrepareExtraParamsContext,
  type ProviderResolveDynamicModelContext,
  type ProviderRuntimeModel,
} from "kaijibot/plugin-sdk/plugin-entry";
import { createProviderApiKeyAuthMethod } from "kaijibot/plugin-sdk/provider-auth-api-key";
import {
  DEFAULT_CONTEXT_TOKENS,
  buildProviderReplayFamilyHooks,
} from "kaijibot/plugin-sdk/provider-model-shared";
import {
  getOpenRouterModelCapabilities,
  loadOpenRouterModelCapabilities,
} from "kaijibot/plugin-sdk/provider-stream-family";
import { buildOpenRouterImageGenerationProvider } from "./image-generation-provider.js";
import { openrouterMediaUnderstandingProvider } from "./media-understanding-provider.js";
import { buildOpenRouterMusicGenerationProvider } from "./music-generation-provider.js";
import { applyOpenrouterConfig, OPENROUTER_DEFAULT_MODEL_REF } from "./onboard.js";
import {
  buildOpenrouterProvider,
  isOpenRouterProxyReasoningUnsupportedModel,
  normalizeOpenRouterBaseUrl,
  OPENROUTER_BASE_URL,
} from "./provider-catalog.js";
import { wrapOpenRouterProviderStream } from "./stream.js";
import { supportsOpenRouterXHighThinking } from "./thinking-policy.js";
import { buildOpenRouterVideoGenerationProvider } from "./video-generation-provider.js";

const PROVIDER_ID = "openrouter";
const OPENROUTER_DEFAULT_MAX_TOKENS = 8192;
const OPENROUTER_CACHE_TTL_MODEL_PREFIXES = [
  "anthropic/",
  "deepseek/",
  "moonshot/",
  "moonshotai/",
  "zai/",
] as const;

function normalizeOpenRouterResolvedModel<T extends ProviderRuntimeModel>(model: T): T | undefined {
  const normalizedBaseUrl = normalizeOpenRouterBaseUrl(model.baseUrl);
  const reasoning = isOpenRouterProxyReasoningUnsupportedModel(model.id) ? false : model.reasoning;
  if (
    (!normalizedBaseUrl || normalizedBaseUrl === model.baseUrl) &&
    reasoning === model.reasoning
  ) {
    return undefined;
  }
  return {
    ...model,
    ...(normalizedBaseUrl ? { baseUrl: normalizedBaseUrl } : {}),
    reasoning,
  };
}

export default definePluginEntry({
  id: "openrouter",
  name: "OpenRouter Provider",
  description: "Bundled OpenRouter provider plugin",
  register(api) {
    function buildDynamicOpenRouterModel(
      ctx: ProviderResolveDynamicModelContext,
    ): ProviderRuntimeModel {
      const capabilities = getOpenRouterModelCapabilities(ctx.modelId);
      return {
        id: ctx.modelId,
        name: capabilities?.name ?? ctx.modelId,
        api: "openai-completions",
        provider: PROVIDER_ID,
        baseUrl: OPENROUTER_BASE_URL,
        reasoning:
          (capabilities?.reasoning ?? false) &&
          !isOpenRouterProxyReasoningUnsupportedModel(ctx.modelId),
        input: capabilities?.input ?? ["text"],
        cost: capabilities?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: capabilities?.contextWindow ?? DEFAULT_CONTEXT_TOKENS,
        maxTokens: capabilities?.maxTokens ?? OPENROUTER_DEFAULT_MAX_TOKENS,
      };
    }

    function isOpenRouterCacheTtlModel(modelId: string): boolean {
      return OPENROUTER_CACHE_TTL_MODEL_PREFIXES.some((prefix) => modelId.startsWith(prefix));
    }

    // Merge configured provider defaults under the per-call extra params so
    // OpenRouter request shaping (provider routing preferences, response
    // cache, model params) keeps one key-level precedence rule: the closer a
    // value is to the call, the more specific it is.
    function prepareOpenRouterExtraParams(
      ctx: ProviderPrepareExtraParamsContext,
    ): Record<string, unknown> {
      // `params` is a provider-specific bag on the configured provider entry.
      const providerEntry = (
        ctx.config?.models?.providers as
          | Record<string, Record<string, unknown> | undefined>
          | undefined
      )?.[PROVIDER_ID];
      const rawConfigParams = providerEntry?.params;
      const configParams =
        rawConfigParams && typeof rawConfigParams === "object" && !Array.isArray(rawConfigParams)
          ? (rawConfigParams as Record<string, unknown>)
          : undefined;
      const incoming = ctx.extraParams ?? {};
      const merged: Record<string, unknown> = { ...configParams, ...incoming };
      const configProvider = configParams?.provider;
      const incomingProvider = incoming.provider;
      if (
        (configProvider && typeof configProvider === "object" && !Array.isArray(configProvider)) ||
        (incomingProvider &&
          typeof incomingProvider === "object" &&
          !Array.isArray(incomingProvider))
      ) {
        merged.provider = {
          ...((configProvider ?? {}) as Record<string, unknown>),
          ...((incomingProvider ?? {}) as Record<string, unknown>),
        };
      }
      return merged;
    }

    api.registerProvider({
      id: PROVIDER_ID,
      label: "OpenRouter",
      docsPath: "/providers/models",
      envVars: ["OPENROUTER_API_KEY"],
      auth: [
        createProviderApiKeyAuthMethod({
          providerId: PROVIDER_ID,
          methodId: "api-key",
          label: "OpenRouter API key",
          hint: "API key",
          optionKey: "openrouterApiKey",
          flagName: "--openrouter-api-key",
          envVar: "OPENROUTER_API_KEY",
          promptMessage: "Enter OpenRouter API key",
          defaultModel: OPENROUTER_DEFAULT_MODEL_REF,
          expectedProviders: ["openrouter"],
          applyConfig: (cfg) => applyOpenrouterConfig(cfg),
          wizard: {
            choiceId: "openrouter-api-key",
            choiceLabel: "OpenRouter API key",
            groupId: "openrouter",
            groupLabel: "OpenRouter",
            groupHint: "API key",
            onboardingScopes: ["text-inference", "image-generation"],
          },
        }),
      ],
      catalog: {
        order: "simple",
        run: async (ctx) => {
          const apiKey = ctx.resolveProviderApiKey(PROVIDER_ID).apiKey;
          if (!apiKey) {
            return null;
          }
          return {
            provider: {
              ...buildOpenrouterProvider(),
              apiKey,
            },
          };
        },
      },
      resolveDynamicModel: (ctx) => buildDynamicOpenRouterModel(ctx),
      prepareDynamicModel: async (ctx) => {
        await loadOpenRouterModelCapabilities(ctx.modelId);
      },
      normalizeConfig: ({ providerConfig }) => {
        const normalizedBaseUrl = normalizeOpenRouterBaseUrl(providerConfig.baseUrl);
        return normalizedBaseUrl && normalizedBaseUrl !== providerConfig.baseUrl
          ? { ...providerConfig, baseUrl: normalizedBaseUrl }
          : undefined;
      },
      normalizeResolvedModel: ({ model }) => normalizeOpenRouterResolvedModel(model),
      normalizeTransport: ({ api, baseUrl }) => {
        const normalizedBaseUrl = normalizeOpenRouterBaseUrl(baseUrl);
        return normalizedBaseUrl && normalizedBaseUrl !== baseUrl
          ? {
              api,
              baseUrl: normalizedBaseUrl,
            }
          : undefined;
      },
      ...buildProviderReplayFamilyHooks({ family: "passthrough-gemini" }),
      prepareExtraParams: (ctx) => prepareOpenRouterExtraParams(ctx),
      resolveReasoningOutputMode: () => "native",
      supportsXHighThinking: ({ modelId }) => supportsOpenRouterXHighThinking(modelId),
      isModernModelRef: () => true,
      wrapStreamFn: wrapOpenRouterProviderStream,
      isCacheTtlEligible: (ctx) => isOpenRouterCacheTtlModel(ctx.modelId),
    });
    api.registerMediaUnderstandingProvider(openrouterMediaUnderstandingProvider);
    api.registerMusicGenerationProvider(buildOpenRouterMusicGenerationProvider());
    // NOTE: image generation is safe to register (the factory is lazy) but its
    // decode helpers are "not implemented in this build" stubs until the
    // plugin-sdk image helpers land; generateImage surfaces a clear error
    // meanwhile. Video generation is fully functional via the OpenRouter
    // video HTTP surface. The speech provider factory calls a plugin-sdk
    // stub eagerly and would throw at boot, so it stays unwired (same
    // convention as deepinfra) until the SDK speech factory lands.
    api.registerImageGenerationProvider(buildOpenRouterImageGenerationProvider());
    api.registerVideoGenerationProvider(buildOpenRouterVideoGenerationProvider());
  },
});

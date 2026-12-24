import { rmSync } from "node:fs";
import type { SpeechProviderPlugin } from "../plugins/types.js";
import { normalizeLowercaseStringOrEmpty } from "../shared/string-coerce.js";
import { asObject, trimToUndefined } from "../tts/provider-error-utils.js";
import type {
  SpeechProviderConfig,
  SpeechProviderConfiguredContext,
  SpeechProviderResolveConfigContext,
  SpeechSynthesisRequest,
  SpeechSynthesisResult,
} from "../tts/provider-types.js";
import {
  assertOkOrThrowHttpError,
  postJsonRequest,
  readProviderBinaryResponse,
  resolveProviderHttpRequestConfig,
} from "./provider-http.js";

// Public speech helpers for bundled or third-party plugins.
//
// Keep this surface provider-facing: types, validation, directive parsing, and
// registry helpers. Runtime synthesis lives on `api.runtime.tts` or narrower
// core/runtime seams, not here.

export type { SpeechProviderPlugin } from "../plugins/types.js";
export type {
  SpeechDirectiveTokenParseContext,
  SpeechDirectiveTokenParseResult,
  SpeechListVoicesRequest,
  SpeechModelOverridePolicy,
  SpeechProviderConfig,
  SpeechProviderConfiguredContext,
  SpeechProviderResolveConfigContext,
  SpeechProviderResolveTalkConfigContext,
  SpeechProviderResolveTalkOverridesContext,
  SpeechProviderOverrides,
  SpeechSynthesisRequest,
  SpeechTelephonySynthesisRequest,
  SpeechVoiceOption,
  TtsDirectiveOverrides,
  TtsDirectiveParseResult,
} from "../tts/provider-types.js";

export { parseTtsDirectives } from "../tts/directives.js";
export {
  canonicalizeSpeechProviderId,
  getSpeechProvider,
  listSpeechProviders,
  normalizeSpeechProviderId,
} from "../tts/provider-registry.js";
export { normalizeTtsAutoMode, TTS_AUTO_MODES } from "../tts/tts-auto-mode.js";
export {
  asBoolean,
  asFiniteNumber,
  asObject,
  readResponseTextLimited,
  trimToUndefined,
  truncateErrorDetail,
} from "../tts/provider-error-utils.js";

const TEMP_FILE_CLEANUP_DELAY_MS = 5 * 60 * 1000; // 5 minutes

export function requireInRange(value: number, min: number, max: number, label: string): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max}`);
  }
}

export function normalizeLanguageCode(code?: string): string | undefined {
  const trimmed = code?.trim();
  if (!trimmed) {
    return undefined;
  }
  const normalized = normalizeLowercaseStringOrEmpty(trimmed);
  if (!/^[a-z]{2}$/.test(normalized)) {
    throw new Error("languageCode must be a 2-letter ISO 639-1 code (e.g. en, de, fr)");
  }
  return normalized;
}

export function normalizeApplyTextNormalization(mode?: string): "auto" | "on" | "off" | undefined {
  const trimmed = mode?.trim();
  if (!trimmed) {
    return undefined;
  }
  const normalized = normalizeLowercaseStringOrEmpty(trimmed);
  if (normalized === "auto" || normalized === "on" || normalized === "off") {
    return normalized;
  }
  throw new Error("applyTextNormalization must be one of: auto, on, off");
}

export function normalizeSeed(seed?: number): number | undefined {
  if (seed == null) {
    return undefined;
  }
  const next = Math.floor(seed);
  if (!Number.isFinite(next) || next < 0 || next > 4_294_967_295) {
    throw new Error("seed must be between 0 and 4294967295");
  }
  return next;
}

export function scheduleCleanup(
  tempDir: string,
  delayMs: number = TEMP_FILE_CLEANUP_DELAY_MS,
): void {
  const timer = setTimeout(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }, delayMs);
  timer.unref();
}

/**
 * Base-URL normalization policy for OpenAI-compatible speech providers.
 *
 * - `trim-trailing-slash`: only trim whitespace and trailing slashes.
 * - `canonical`: additionally map known legacy aliases onto the canonical
 *   `defaultBaseUrl` (used when a provider moved its API host but older
 *   configured URLs should keep working).
 */
export type OpenAiCompatibleSpeechBaseUrlPolicy = {
  kind: "trim-trailing-slash" | "canonical";
  aliases?: readonly string[];
};

export type OpenAiCompatibleSpeechProviderConfig<
  TExtra extends Record<string, unknown> = Record<string, unknown>,
> = {
  id: string;
  label: string;
  aliases?: string[];
  autoSelectOrder?: number;
  models?: readonly string[];
  voices?: readonly string[];
  defaultModel: string;
  defaultVoice: string;
  defaultBaseUrl: string;
  /** Environment variable consulted when provider config omits an API key. */
  envKey?: string;
  /** Documented response formats (kept as provider-owned metadata). */
  responseFormats?: readonly string[];
  defaultResponseFormat: string;
  /** Response formats the downstream voice pipeline can play directly. */
  voiceCompatibleResponseFormats?: readonly string[];
  baseUrlPolicy?: OpenAiCompatibleSpeechBaseUrlPolicy;
  normalizeModel?: (modelId: string) => string;
  extraHeaders?: Record<string, string>;
  apiErrorLabel: string;
  missingApiKeyError: string;
  readExtraConfig?: (raw: Record<string, unknown> | undefined) => TExtra | undefined;
  extraJsonBodyFields?: readonly { configKey: string; requestKey?: string }[];
};

export type OpenAiCompatibleSpeechProvider = SpeechProviderPlugin & {
  defaultModel: string;
  defaultVoice: string;
};

/**
 * Build an OpenAI-compatible `/audio/speech` speech provider (DeepInfra,
 * OpenRouter, and other OpenAI-shaped TTS gateways).
 *
 * Config normalization, key resolution (provider config -> model config -> env),
 * the POST contract, and the binary response read follow the shared
 * OpenAI-compatible TTS conventions so every provider on this factory behaves
 * identically at the HTTP layer.
 */
export function createOpenAiCompatibleSpeechProvider<
  TExtra extends Record<string, unknown> = Record<string, unknown>,
>(config: OpenAiCompatibleSpeechProviderConfig<TExtra>): OpenAiCompatibleSpeechProvider {
  const applyBaseUrlPolicy = (baseUrl: string | undefined): string | undefined => {
    const trimmed = trimToUndefined(baseUrl)?.replace(/\/+$/u, "");
    if (!trimmed) {
      return undefined;
    }
    if (config.baseUrlPolicy?.kind === "canonical") {
      const aliases = (config.baseUrlPolicy.aliases ?? []).map((alias) =>
        alias.replace(/\/+$/u, ""),
      );
      return aliases.includes(trimmed) ? config.defaultBaseUrl : trimmed;
    }
    return trimmed;
  };

  const resolveApiKey = (providerConfig: Record<string, unknown>): string | undefined =>
    trimToUndefined(providerConfig.apiKey) ??
    (config.envKey ? trimToUndefined(process.env[config.envKey]) : undefined);

  const provider: OpenAiCompatibleSpeechProvider = {
    id: config.id,
    label: config.label,
    ...(config.aliases ? { aliases: config.aliases } : {}),
    ...(config.autoSelectOrder !== undefined ? { autoSelectOrder: config.autoSelectOrder } : {}),
    ...(config.models ? { models: config.models } : {}),
    ...(config.voices ? { voices: config.voices } : {}),
    defaultModel: config.defaultModel,
    defaultVoice: config.defaultVoice,
    resolveConfig: ({ rawConfig }: SpeechProviderResolveConfigContext): SpeechProviderConfig => {
      const providers = asObject(rawConfig?.providers);
      const raw = asObject(providers?.[config.id]) ?? asObject(rawConfig?.[config.id]);
      const resolved: Record<string, unknown> = {};
      const apiKey = trimToUndefined(raw?.apiKey);
      if (apiKey) {
        resolved.apiKey = apiKey;
      }
      const baseUrl = applyBaseUrlPolicy(trimToUndefined(raw?.baseUrl));
      if (baseUrl) {
        resolved.baseUrl = baseUrl;
      }
      const modelId = trimToUndefined(raw?.modelId) ?? trimToUndefined(raw?.model);
      resolved.model = modelId
        ? (config.normalizeModel?.(modelId) ?? modelId)
        : config.defaultModel;
      resolved.voice = trimToUndefined(raw?.voiceId) ?? trimToUndefined(raw?.voice);
      if (!resolved.voice) {
        resolved.voice = config.defaultVoice;
      }
      if (typeof raw?.speed === "number" && Number.isFinite(raw.speed)) {
        resolved.speed = raw.speed;
      }
      const responseFormat = trimToUndefined(raw?.responseFormat)?.toLowerCase();
      if (responseFormat) {
        resolved.responseFormat = responseFormat;
      }
      const extra = config.readExtraConfig?.(raw);
      if (extra) {
        for (const [key, value] of Object.entries(extra)) {
          if (value !== undefined) {
            resolved[key] = value;
          }
        }
      }
      return resolved;
    },
    isConfigured: ({ providerConfig }: SpeechProviderConfiguredContext) =>
      Boolean(resolveApiKey(providerConfig ?? {})),
    synthesize: async (req: SpeechSynthesisRequest): Promise<SpeechSynthesisResult> => {
      const providerConfig = req.providerConfig ?? {};
      const cfgProviders = asObject(req.cfg?.models?.providers);
      const cfgProvider = asObject(cfgProviders?.[config.id]);
      const apiKey =
        trimToUndefined(providerConfig.apiKey) ??
        trimToUndefined(cfgProvider?.apiKey) ??
        (config.envKey ? trimToUndefined(process.env[config.envKey]) : undefined);
      if (!apiKey) {
        throw new Error(config.missingApiKeyError);
      }
      const responseFormat =
        trimToUndefined(providerConfig.responseFormat)?.toLowerCase() ??
        config.defaultResponseFormat;
      const body: Record<string, unknown> = {
        model: trimToUndefined(providerConfig.model) ?? config.defaultModel,
        input: req.text,
        voice: trimToUndefined(providerConfig.voice) ?? config.defaultVoice,
        response_format: responseFormat,
      };
      if (typeof providerConfig.speed === "number") {
        body.speed = providerConfig.speed;
      }
      const extra = config.readExtraConfig?.(providerConfig);
      for (const field of config.extraJsonBodyFields ?? []) {
        const value = extra?.[field.configKey] ?? providerConfig[field.configKey];
        if (value !== undefined) {
          body[field.requestKey ?? field.configKey] = value;
        }
      }
      const { baseUrl, allowPrivateNetwork, headers, dispatcherPolicy } =
        resolveProviderHttpRequestConfig({
          baseUrl: applyBaseUrlPolicy(
            trimToUndefined(providerConfig.baseUrl) ?? trimToUndefined(cfgProvider?.baseUrl),
          ),
          defaultBaseUrl: config.defaultBaseUrl,
          allowPrivateNetwork: false,
          defaultHeaders: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            ...config.extraHeaders,
          },
          provider: config.id,
          capability: "audio",
          transport: "http",
        });
      const { response, release } = await postJsonRequest({
        url: `${baseUrl}/audio/speech`,
        headers,
        body,
        timeoutMs: req.timeoutMs,
        fetchFn: fetch,
        allowPrivateNetwork,
        dispatcherPolicy,
      });
      try {
        await assertOkOrThrowHttpError(response, config.apiErrorLabel);
        const audioBuffer = Buffer.from(
          await readProviderBinaryResponse(response, config.apiErrorLabel, "audio"),
        );
        return {
          audioBuffer,
          outputFormat: responseFormat,
          fileExtension: `.${responseFormat}`,
          voiceCompatible: (config.voiceCompatibleResponseFormats ?? []).includes(responseFormat),
        };
      } finally {
        await release();
      }
    },
  };
  return provider;
}

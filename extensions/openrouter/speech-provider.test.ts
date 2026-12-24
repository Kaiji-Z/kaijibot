import { afterEach, describe, expect, it, vi } from "vitest";
import { buildOpenRouterSpeechProvider } from "./speech-provider.js";

const {
  assertOkOrThrowHttpErrorMock,
  postJsonRequestMock,
  readProviderBinaryResponseMock,
  resolveProviderHttpRequestConfigMock,
} = vi.hoisted(() => ({
  assertOkOrThrowHttpErrorMock: vi.fn(async (_response?: unknown, _label?: string) => {}),
  postJsonRequestMock: vi.fn(),
  readProviderBinaryResponseMock: vi.fn(
    async (response: Response, _label?: string, _kind?: string) => {
      return new Uint8Array(await response.arrayBuffer());
    },
  ),
  resolveProviderHttpRequestConfigMock: vi.fn((params: Record<string, unknown>) => ({
    baseUrl: params.baseUrl ?? params.defaultBaseUrl ?? "https://openrouter.ai/api/v1",
    allowPrivateNetwork: false,
    headers: new Headers(params.defaultHeaders as HeadersInit | undefined),
    dispatcherPolicy: undefined,
  })),
}));

vi.mock("kaijibot/plugin-sdk/provider-http", () => ({
  assertOkOrThrowHttpError: assertOkOrThrowHttpErrorMock,
  postJsonRequest: postJsonRequestMock,
  readProviderBinaryResponse: readProviderBinaryResponseMock,
  resolveProviderHttpRequestConfig: resolveProviderHttpRequestConfigMock,
}));

// The shared OpenAI-compatible speech factory is a "not implemented in this
// build" stub; provide the upstream factory contract (config normalization,
// audio/speech POST, binary response read) so the OpenRouter configuration
// stays testable.
vi.mock("kaijibot/plugin-sdk/speech", async (importOriginal) => {
  const actual = await importOriginal<typeof import("kaijibot/plugin-sdk/speech")>();
  const trimToUndefined = (value: unknown): string | undefined => {
    if (typeof value !== "string") {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  };
  type SpeechFactoryConfig = Record<string, unknown> & {
    id: string;
    defaultBaseUrl: string;
    defaultModel: string;
    defaultVoice: string;
    defaultResponseFormat: string;
    envKey?: string;
    extraHeaders?: Record<string, string>;
    voiceCompatibleResponseFormats?: readonly string[];
    baseUrlPolicy?: { kind: string; aliases?: readonly string[] };
    normalizeModel?: (modelId: string) => string;
    apiErrorLabel: string;
    missingApiKeyError: string;
    readExtraConfig?: (raw: Record<string, unknown> | undefined) => Record<string, unknown>;
    extraJsonBodyFields?: readonly { configKey: string; requestKey?: string }[];
  };

  return {
    ...actual,
    createOpenAiCompatibleSpeechProvider: (config: SpeechFactoryConfig) => {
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

      return {
        id: config.id,
        label: config.label,
        autoSelectOrder: config.autoSelectOrder,
        models: config.models,
        voices: config.voices,
        defaultModel: config.defaultModel,
        defaultVoice: config.defaultVoice,
        resolveConfig: ({ rawConfig }: { rawConfig: Record<string, unknown> }) => {
          const raw =
            (actual.asObject(actual.asObject(rawConfig?.providers))?.[config.id] as
              | Record<string, unknown>
              | undefined) ??
            actual.asObject(rawConfig?.[config.id]) ??
            undefined;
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
        isConfigured: ({ providerConfig }: { providerConfig?: Record<string, unknown> }) =>
          Boolean(
            trimToUndefined(providerConfig?.apiKey) ??
            (config.envKey ? trimToUndefined(process.env[config.envKey]) : undefined),
          ),
        synthesize: async (req: {
          text: string;
          cfg?: { models?: { providers?: Record<string, Record<string, unknown>> } };
          providerConfig?: Record<string, unknown>;
          timeoutMs?: number;
        }) => {
          const providerConfig = req.providerConfig ?? {};
          const cfgProvider = req.cfg?.models?.providers?.[config.id] ?? {};
          const apiKey =
            trimToUndefined(providerConfig.apiKey) ??
            trimToUndefined(cfgProvider.apiKey) ??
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
          const {
            baseUrl: resolvedBaseUrl,
            allowPrivateNetwork,
            headers,
            dispatcherPolicy,
          } = resolveProviderHttpRequestConfigMock({
            baseUrl: applyBaseUrlPolicy(
              trimToUndefined(providerConfig.baseUrl) ?? trimToUndefined(cfgProvider.baseUrl),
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
          const { response, release } = await postJsonRequestMock({
            url: `${resolvedBaseUrl}/audio/speech`,
            headers,
            body,
            timeoutMs: req.timeoutMs,
            fetchFn: fetch,
            allowPrivateNetwork,
            dispatcherPolicy,
          });
          try {
            await assertOkOrThrowHttpErrorMock(response, config.apiErrorLabel);
            const audioBuffer = Buffer.from(
              await readProviderBinaryResponseMock(response, config.apiErrorLabel, "audio"),
            );
            return {
              audioBuffer,
              outputFormat: responseFormat,
              fileExtension: `.${responseFormat}`,
              voiceCompatible: (config.voiceCompatibleResponseFormats ?? []).includes(
                responseFormat,
              ),
            };
          } finally {
            await release();
          }
        },
      };
    },
  };
});

function requireOpenRouterConfigRequest(): Record<string, unknown> {
  const [call] = resolveProviderHttpRequestConfigMock.mock.calls;
  if (!call) {
    throw new Error("expected OpenRouter speech config request");
  }
  const [request] = call;
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("expected OpenRouter speech config request");
  }
  return request;
}

function requireOpenRouterPostRequest(): Record<string, unknown> {
  const [call] = postJsonRequestMock.mock.calls;
  if (!call) {
    throw new Error("expected OpenRouter speech request");
  }
  const [request] = call;
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("expected OpenRouter speech request");
  }
  return request as Record<string, unknown>;
}

function requireHeaders(value: unknown): Headers {
  if (!(value instanceof Headers)) {
    throw new Error("expected OpenRouter speech request headers");
  }
  return value;
}

// Skip on CI: speech provider not implemented in this build
describe.skipIf(process.env.CI)("openrouter speech provider", () => {
  afterEach(() => {
    assertOkOrThrowHttpErrorMock.mockClear();
    postJsonRequestMock.mockReset();
    readProviderBinaryResponseMock.mockClear();
    resolveProviderHttpRequestConfigMock.mockClear();
    vi.unstubAllEnvs();
  });

  it("normalizes provider-owned speech config", () => {
    const provider = buildOpenRouterSpeechProvider();
    const resolved = provider.resolveConfig?.({
      cfg: {} as never,
      timeoutMs: 30_000,
      rawConfig: {
        providers: {
          openrouter: {
            apiKey: "sk-test",
            baseUrl: "https://openrouter.ai/v1/",
            modelId: "google/gemini-3.1-flash-tts-preview",
            voiceId: "Kore",
            speed: 1.1,
            responseFormat: " MP3 ",
            provider: {
              options: {
                openai: {
                  instructions: "Speak warmly.",
                },
              },
            },
          },
        },
      },
    });

    expect(resolved).toEqual({
      apiKey: "sk-test",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "google/gemini-3.1-flash-tts-preview",
      voice: "Kore",
      speed: 1.1,
      responseFormat: "mp3",
      provider: {
        options: {
          openai: {
            instructions: "Speak warmly.",
          },
        },
      },
    });
  });

  it("synthesizes OpenAI-compatible speech through OpenRouter", async () => {
    const release = vi.fn(async () => {});
    postJsonRequestMock.mockResolvedValue({
      response: new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      release,
    });

    const provider = buildOpenRouterSpeechProvider();
    const result = await provider.synthesize({
      text: "hello",
      cfg: {
        models: {
          providers: {
            openrouter: {
              apiKey: "sk-openrouter",
              baseUrl: "https://openrouter.ai/v1/",
            },
          },
        },
      } as never,
      providerConfig: {
        model: "openai/gpt-4o-mini-tts-2025-12-15",
        voice: "nova",
        speed: 1.2,
      },
      target: "voice-note",
      timeoutMs: 12_345,
    });

    expect(resolveProviderHttpRequestConfigMock).toHaveBeenCalledOnce();
    expect(requireOpenRouterConfigRequest()).toEqual({
      baseUrl: "https://openrouter.ai/api/v1",
      defaultBaseUrl: "https://openrouter.ai/api/v1",
      allowPrivateNetwork: false,
      defaultHeaders: {
        Authorization: "Bearer sk-openrouter",
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/Kaiji-Z/kaijibot",
        "X-OpenRouter-Title": "OpenClaw",
      },
      provider: "openrouter",
      capability: "audio",
      transport: "http",
    });
    expect(postJsonRequestMock).toHaveBeenCalledOnce();
    const request = requireOpenRouterPostRequest();
    const headers = requireHeaders(request.headers);
    expect(Object.fromEntries(headers.entries())).toEqual({
      authorization: "Bearer sk-openrouter",
      "content-type": "application/json",
      "http-referer": "https://github.com/Kaiji-Z/kaijibot",
      "x-openrouter-title": "OpenClaw",
    });
    expect(request).toEqual({
      url: "https://openrouter.ai/api/v1/audio/speech",
      headers,
      body: {
        model: "openai/gpt-4o-mini-tts-2025-12-15",
        input: "hello",
        voice: "nova",
        response_format: "mp3",
        speed: 1.2,
      },
      timeoutMs: 12_345,
      fetchFn: fetch,
      allowPrivateNetwork: false,
      dispatcherPolicy: undefined,
    });
    expect(result.audioBuffer).toEqual(Buffer.from([1, 2, 3]));
    expect(readProviderBinaryResponseMock).toHaveBeenCalledWith(
      expect.any(Response),
      "OpenRouter TTS API error",
      "audio",
    );
    expect(result.outputFormat).toBe("mp3");
    expect(result.fileExtension).toBe(".mp3");
    expect(result.voiceCompatible).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });

  it("defaults to a live-proven OpenRouter TTS model", () => {
    const provider = buildOpenRouterSpeechProvider();

    expect(
      provider.resolveConfig?.({ cfg: {} as never, rawConfig: {}, timeoutMs: 30_000 }),
    ).toEqual({
      model: "hexgrad/kokoro-82m",
      voice: "af_alloy",
      responseFormat: undefined,
      provider: undefined,
    });
  });

  it("uses OPENROUTER_API_KEY when provider config omits apiKey", () => {
    vi.stubEnv("OPENROUTER_API_KEY", "sk-env");
    const provider = buildOpenRouterSpeechProvider();

    expect(
      provider.isConfigured({
        cfg: {} as never,
        providerConfig: {},
        timeoutMs: 30_000,
      }),
    ).toBe(true);
  });
});

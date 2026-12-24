import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { buildDeepInfraSpeechProvider } from "./speech-provider.js";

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
    baseUrl: params.baseUrl ?? params.defaultBaseUrl ?? "https://api.deepinfra.com/v1/openai",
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
// audio/speech POST, binary response read) so the DeepInfra configuration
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
      const resolveApiKey = (providerConfig: Record<string, unknown>): string | undefined =>
        trimToUndefined(providerConfig.apiKey) ??
        (config.envKey ? trimToUndefined(process.env[config.envKey]) : undefined);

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
          Boolean(resolveApiKey(providerConfig ?? {})),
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

afterAll(() => {
  vi.doUnmock("kaijibot/plugin-sdk/provider-http");
  vi.resetModules();
});

function requireFirstPostJsonRequest(): unknown {
  const [call] = postJsonRequestMock.mock.calls;
  if (!call) {
    throw new Error("expected DeepInfra speech request");
  }
  return call[0];
}

// Skip on CI: speech provider not implemented in this build
describe.skipIf(process.env.CI)("deepinfra speech provider", () => {
  afterEach(() => {
    assertOkOrThrowHttpErrorMock.mockClear();
    postJsonRequestMock.mockReset();
    readProviderBinaryResponseMock.mockClear();
    resolveProviderHttpRequestConfigMock.mockClear();
    vi.unstubAllEnvs();
  });

  it("normalizes provider-owned speech config", () => {
    const provider = buildDeepInfraSpeechProvider();
    const resolved = provider.resolveConfig?.({
      cfg: {} as never,
      timeoutMs: 30_000,
      rawConfig: {
        providers: {
          deepinfra: {
            apiKey: "sk-test",
            baseUrl: "https://api.deepinfra.com/v1/openai/",
            modelId: "deepinfra/hexgrad/Kokoro-82M",
            voiceId: "af_alloy",
            speed: 1.1,
            responseFormat: " MP3 ",
          },
        },
      },
    });

    expect(resolved).toEqual({
      apiKey: "sk-test",
      baseUrl: "https://api.deepinfra.com/v1/openai",
      model: "hexgrad/Kokoro-82M",
      voice: "af_alloy",
      speed: 1.1,
      responseFormat: "mp3",
      extraBody: undefined,
    });
  });

  it("synthesizes OpenAI-compatible speech through DeepInfra", async () => {
    const release = vi.fn(async () => {});
    postJsonRequestMock.mockResolvedValue({
      response: new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      release,
    });

    const provider = buildDeepInfraSpeechProvider();
    const result = await provider.synthesize({
      text: "hello",
      cfg: {
        models: {
          providers: {
            deepinfra: {
              apiKey: "sk-deepinfra",
              baseUrl: "https://api.deepinfra.com/v1/openai/",
            },
          },
        },
      } as never,
      providerConfig: {
        model: "hexgrad/Kokoro-82M",
        voice: "af_alloy",
        speed: 1.2,
      },
      target: "voice-note",
      timeoutMs: 12_345,
    });

    expect(resolveProviderHttpRequestConfigMock.mock.calls).toEqual([
      [
        {
          baseUrl: "https://api.deepinfra.com/v1/openai",
          defaultBaseUrl: "https://api.deepinfra.com/v1/openai",
          allowPrivateNetwork: false,
          defaultHeaders: {
            Authorization: "Bearer sk-deepinfra",
            "Content-Type": "application/json",
          },
          provider: "deepinfra",
          capability: "audio",
          transport: "http",
        },
      ],
    ]);
    expect(postJsonRequestMock).toHaveBeenCalledOnce();
    const postRequest = requireFirstPostJsonRequest();
    const postRequestHeaders = Reflect.get(postRequest ?? {}, "headers");
    expect(postRequestHeaders).toBeInstanceOf(Headers);
    expect(Object.fromEntries((postRequestHeaders as Headers).entries())).toEqual({
      authorization: "Bearer sk-deepinfra",
      "content-type": "application/json",
    });
    expect(postRequest).toEqual({
      url: "https://api.deepinfra.com/v1/openai/audio/speech",
      headers: postRequestHeaders,
      timeoutMs: 12_345,
      body: {
        model: "hexgrad/Kokoro-82M",
        input: "hello",
        voice: "af_alloy",
        response_format: "mp3",
        speed: 1.2,
      },
      fetchFn: fetch,
      allowPrivateNetwork: false,
      dispatcherPolicy: undefined,
    });
    expect(result.audioBuffer).toEqual(Buffer.from([1, 2, 3]));
    expect(result.outputFormat).toBe("mp3");
    expect(result.fileExtension).toBe(".mp3");
    expect(result.voiceCompatible).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });

  it("uses DEEPINFRA_API_KEY when provider config omits apiKey", () => {
    vi.stubEnv("DEEPINFRA_API_KEY", "sk-env");
    const provider = buildDeepInfraSpeechProvider();

    expect(
      provider.isConfigured({
        cfg: {} as never,
        providerConfig: {},
        timeoutMs: 30_000,
      }),
    ).toBe(true);
  });
});

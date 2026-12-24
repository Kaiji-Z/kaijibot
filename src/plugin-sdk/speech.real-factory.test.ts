import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenAiCompatibleSpeechProvider } from "./speech.js";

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
    baseUrl: params.baseUrl ?? params.defaultBaseUrl,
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

function buildRealTestProvider() {
  return createOpenAiCompatibleSpeechProvider({
    id: "test-tts",
    label: "Test TTS",
    defaultBaseUrl: "https://api.test-tts.example/v1",
    defaultModel: "test-tts-model",
    defaultVoice: "alloy",
    defaultResponseFormat: "mp3",
    envKey: "TEST_TTS_API_KEY",
    voiceCompatibleResponseFormats: ["mp3"],
    baseUrlPolicy: {
      kind: "canonical",
      aliases: ["https://api.test-tts.example/v1-legacy"],
    },
    apiErrorLabel: "Test TTS API error",
    missingApiKeyError: "Test TTS API key missing",
  });
}

// Direct coverage for the real OpenAI-compatible speech factory: the bundled
// speech extensions test their own mock factories, so without this suite the
// factory's actual HTTP contract would have no regression guard.
describe("createOpenAiCompatibleSpeechProvider (real factory)", () => {
  afterEach(() => {
    postJsonRequestMock.mockReset();
    readProviderBinaryResponseMock.mockClear();
    resolveProviderHttpRequestConfigMock.mockClear();
    assertOkOrThrowHttpErrorMock.mockClear();
    vi.unstubAllEnvs();
  });

  it("normalizes provider config with canonical baseUrl mapping", () => {
    const provider = buildRealTestProvider();
    const resolved = provider.resolveConfig?.({
      cfg: {} as never,
      timeoutMs: 30_000,
      rawConfig: {
        providers: {
          "test-tts": {
            apiKey: "sk-test",
            baseUrl: "https://api.test-tts.example/v1-legacy/",
            modelId: "test-tts-model-hd",
            voiceId: "nova",
            speed: 1.1,
            responseFormat: " MP3 ",
          },
        },
      },
    });

    expect(resolved).toEqual({
      apiKey: "sk-test",
      baseUrl: "https://api.test-tts.example/v1",
      model: "test-tts-model-hd",
      voice: "nova",
      speed: 1.1,
      responseFormat: "mp3",
    });
  });

  it("synthesizes speech over the OpenAI-compatible POST contract", async () => {
    const release = vi.fn(async () => {});
    postJsonRequestMock.mockResolvedValue({
      response: new Response(new Uint8Array([7, 8, 9]), { status: 200 }),
      release,
    });

    const provider = buildRealTestProvider();
    const result = await provider.synthesize({
      text: "hello factory",
      cfg: {
        models: {
          providers: {
            "test-tts": {
              apiKey: "sk-cfg",
              baseUrl: "https://api.test-tts.example/v1-legacy",
            },
          },
        },
      } as never,
      providerConfig: {
        model: "test-tts-model-hd",
        voice: "nova",
        speed: 1.2,
      },
      target: "voice-note",
      timeoutMs: 12_345,
    });

    expect(resolveProviderHttpRequestConfigMock).toHaveBeenCalledOnce();
    const [configRequest] = resolveProviderHttpRequestConfigMock.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(configRequest.baseUrl).toBe("https://api.test-tts.example/v1");
    expect(configRequest.defaultBaseUrl).toBe("https://api.test-tts.example/v1");
    expect(configRequest.defaultHeaders).toEqual({
      Authorization: "Bearer sk-cfg",
      "Content-Type": "application/json",
    });

    expect(postJsonRequestMock).toHaveBeenCalledOnce();
    const [postRequest] = postJsonRequestMock.mock.calls[0] as [Record<string, unknown>];
    expect(postRequest.url).toBe("https://api.test-tts.example/v1/audio/speech");
    expect(postRequest.body).toEqual({
      model: "test-tts-model-hd",
      input: "hello factory",
      voice: "nova",
      response_format: "mp3",
      speed: 1.2,
    });
    expect(postRequest.timeoutMs).toBe(12_345);

    expect(readProviderBinaryResponseMock).toHaveBeenCalledWith(
      expect.any(Response),
      "Test TTS API error",
      "audio",
    );
    expect(result.audioBuffer).toEqual(Buffer.from([7, 8, 9]));
    expect(result.outputFormat).toBe("mp3");
    expect(result.fileExtension).toBe(".mp3");
    expect(result.voiceCompatible).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });

  it("falls back to the env key when provider config omits apiKey", () => {
    vi.stubEnv("TEST_TTS_API_KEY", "sk-env");
    const provider = buildRealTestProvider();

    expect(provider.isConfigured({ cfg: {} as never, providerConfig: {}, timeoutMs: 30_000 })).toBe(
      true,
    );
  });

  it("throws the configured missing-key error when no key resolves", async () => {
    const provider = buildRealTestProvider();

    await expect(
      provider.synthesize({
        text: "hello",
        cfg: {} as never,
        providerConfig: {},
        target: "voice-note",
        timeoutMs: 1_000,
      }),
    ).rejects.toThrow("Test TTS API key missing");
  });
});

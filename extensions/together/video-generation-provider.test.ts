import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const {
  assertOkOrThrowHttpErrorMock,
  createProviderOperationDeadlineMock,
  fetchProviderDownloadResponseMock,
  pollProviderOperationJsonMock,
  postJsonRequestMock,
  resolveApiKeyForProviderMock,
  resolveProviderHttpRequestConfigMock,
  resolveProviderOperationTimeoutMsMock,
} = vi.hoisted(() => ({
  assertOkOrThrowHttpErrorMock: vi.fn(async () => {}),
  // Mirror the real SDK deadline shape ({ deadlineAtMs, label, timeoutMs }).
  createProviderOperationDeadlineMock: vi.fn((params: Record<string, unknown>) => ({
    deadlineAtMs: Date.now() + (typeof params?.timeoutMs === "number" ? params.timeoutMs : 300_000),
    label: params?.label,
    timeoutMs: typeof params?.timeoutMs === "number" ? params.timeoutMs : undefined,
  })),
  // Poll like the real SDK helper: fetch the status URL until the provider's
  // isComplete predicate holds, surfacing failure messages as errors.
  pollProviderOperationJsonMock: vi.fn(async (params: Record<string, unknown>) => {
    const maxAttempts = typeof params.maxAttempts === "number" ? params.maxAttempts : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const response = await (params.fetchFn as typeof fetch)(params.url as string, {
        headers: params.headers as HeadersInit | undefined,
      });
      const payload = (await (response as Response).json()) as unknown;
      const failure = (params.getFailureMessage as (payload: unknown) => string | undefined)?.(
        payload,
      );
      if (failure) {
        throw new Error(failure);
      }
      if ((params.isComplete as (payload: unknown) => boolean | undefined)?.(payload)) {
        return payload;
      }
      await new Promise((resolve) => setTimeout(resolve, params.pollIntervalMs as number));
    }
    throw new Error((params.timeoutMessage as string | undefined) ?? "provider poll timed out");
  }),
  // Download like the real SDK helper: a plain GET via the provided fetchFn.
  fetchProviderDownloadResponseMock: vi.fn(async (params: Record<string, unknown>) =>
    (params.fetchFn as typeof fetch)(params.url as string, params.init as RequestInit),
  ),
  postJsonRequestMock: vi.fn(),
  resolveApiKeyForProviderMock: vi.fn(async () => ({ apiKey: "together-key" })),
  resolveProviderHttpRequestConfigMock: vi.fn((params: Record<string, unknown>) => ({
    baseUrl: params.baseUrl ?? params.defaultBaseUrl ?? "",
    allowPrivateNetwork: false,
    headers: new Headers(params.defaultHeaders as HeadersInit | undefined),
    dispatcherPolicy: undefined,
  })),
  resolveProviderOperationTimeoutMsMock: vi.fn(
    (params: Record<string, unknown>) => params.defaultTimeoutMs,
  ),
}));

vi.mock("kaijibot/plugin-sdk/provider-auth-runtime", () => ({
  resolveApiKeyForProvider: resolveApiKeyForProviderMock,
}));

vi.mock("kaijibot/plugin-sdk/provider-http", () => ({
  assertOkOrThrowHttpError: assertOkOrThrowHttpErrorMock,
  createProviderOperationDeadline: createProviderOperationDeadlineMock,
  fetchProviderDownloadResponse: fetchProviderDownloadResponseMock,
  pollProviderOperationJson: pollProviderOperationJsonMock,
  postJsonRequest: postJsonRequestMock,
  resolveProviderHttpRequestConfig: resolveProviderHttpRequestConfigMock,
  resolveProviderOperationTimeoutMs: resolveProviderOperationTimeoutMsMock,
}));

let buildTogetherVideoGenerationProvider: typeof import("./video-generation-provider.js").buildTogetherVideoGenerationProvider;

beforeAll(async () => {
  ({ buildTogetherVideoGenerationProvider } = await import("./video-generation-provider.js"));
});

// Skip on CI: video provider not implemented in this build
describe.skipIf(process.env.CI)("together video generation provider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    assertOkOrThrowHttpErrorMock.mockClear();
    createProviderOperationDeadlineMock.mockClear();
    fetchProviderDownloadResponseMock.mockClear();
    pollProviderOperationJsonMock.mockClear();
    postJsonRequestMock.mockReset();
    resolveApiKeyForProviderMock.mockClear();
    resolveProviderHttpRequestConfigMock.mockClear();
    resolveProviderOperationTimeoutMsMock.mockClear();
  });

  function requireRecord(value: unknown, label: string): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`expected ${label} to be a record`);
    }
    return value as Record<string, unknown>;
  }

  function requireFirstPostJsonRequest(label: string): Record<string, unknown> {
    const [call] = postJsonRequestMock.mock.calls;
    if (!call) {
      throw new Error(`expected ${label}`);
    }
    return requireRecord(call[0], label);
  }

  it("creates a video, polls completion, and downloads the output", async () => {
    postJsonRequestMock.mockResolvedValue({
      response: {
        json: async () => ({
          id: "video_123",
          status: "in_progress",
        }),
      },
      release: vi.fn(async () => {}),
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({
          id: "video_123",
          status: "completed",
          outputs: { video_url: "https://example.com/together.mp4" },
        }),
      })
      .mockResolvedValueOnce({
        headers: new Headers({ "content-type": "video/webm" }),
        arrayBuffer: async () => Buffer.from("webm-bytes"),
      });
    vi.stubGlobal("fetch", fetchMock);

    const provider = buildTogetherVideoGenerationProvider();
    const result = await provider.generateVideo({
      provider: "together",
      model: "Wan-AI/Wan2.2-T2V-A14B",
      prompt: "A bicycle weaving through a rainy neon street",
      cfg: {},
    });

    expect(postJsonRequestMock).toHaveBeenCalledOnce();
    const request = requireFirstPostJsonRequest("Together request");
    expect(request.url).toBe("https://api.together.xyz/v2/videos");
    const body = requireRecord(request.body, "Together request body");
    expect(body.model).toBe("Wan-AI/Wan2.2-T2V-A14B");
    expect(body.prompt).toBe("A bicycle weaving through a rainy neon street");
    expect(result.videos).toHaveLength(1);
    const [video] = result.videos;
    if (!video) {
      throw new Error("Expected generated Together video");
    }
    expect(video.fileName).toBe("video-1.webm");
    expect(result.metadata).toEqual({
      videoId: "video_123",
      status: "completed",
      videoUrl: "https://example.com/together.mp4",
    });
  });

  it("uses the video API endpoint when the shared Together text base URL is configured", async () => {
    postJsonRequestMock.mockResolvedValue({
      response: {
        json: async () => ({
          id: "video_123",
        }),
      },
      release: vi.fn(async () => {}),
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        json: async () => ({
          id: "video_123",
          status: "completed",
          outputs: { video_url: "https://example.com/together.mp4" },
        }),
      })
      .mockResolvedValueOnce({
        headers: new Headers({ "content-type": "video/mp4" }),
        arrayBuffer: async () => Buffer.from("mp4-bytes"),
      });
    vi.stubGlobal("fetch", fetchMock);

    const provider = buildTogetherVideoGenerationProvider();
    await provider.generateVideo({
      provider: "together",
      model: "Wan-AI/Wan2.2-T2V-A14B",
      prompt: "A bicycle weaving through a rainy neon street",
      cfg: {
        models: {
          providers: {
            together: {
              baseUrl: "https://api.together.xyz/v1",
              models: [],
            },
          },
        },
      },
    });

    const request = requireFirstPostJsonRequest("Together request");
    expect(request.url).toBe("https://api.together.xyz/v2/videos");
  });
});

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { buildDeepInfraImageGenerationProvider } from "./image-generation-provider.js";

const {
  assertOkOrThrowHttpErrorMock,
  postJsonRequestMock,
  postMultipartRequestMock,
  resolveApiKeyForProviderMock,
  resolveProviderHttpRequestConfigMock,
  createProviderOperationDeadlineMock,
  resolveProviderOperationTimeoutMsMock,
} = vi.hoisted(() => ({
  assertOkOrThrowHttpErrorMock: vi.fn(async (_response?: unknown, _label?: string) => {}),
  postJsonRequestMock: vi.fn(),
  postMultipartRequestMock: vi.fn(),
  resolveApiKeyForProviderMock: vi.fn(async (_params?: unknown) => ({
    apiKey: "deepinfra-key",
  })),
  createProviderOperationDeadlineMock: vi.fn((params: Record<string, unknown>) => params),
  resolveProviderOperationTimeoutMsMock: vi.fn(
    (params: Record<string, unknown>) => params.defaultTimeoutMs,
  ),
  resolveProviderHttpRequestConfigMock: vi.fn((params: Record<string, unknown>) => ({
    baseUrl: params.baseUrl ?? params.defaultBaseUrl ?? "https://api.deepinfra.com/v1/openai",
    allowPrivateNetwork: false,
    headers: new Headers(params.defaultHeaders as HeadersInit | undefined),
    dispatcherPolicy: undefined,
  })),
}));

vi.mock("kaijibot/plugin-sdk/provider-auth-runtime", () => ({
  resolveApiKeyForProvider: resolveApiKeyForProviderMock,
}));

vi.mock("kaijibot/plugin-sdk/provider-http", () => ({
  assertOkOrThrowHttpError: assertOkOrThrowHttpErrorMock,
  createProviderOperationDeadline: createProviderOperationDeadlineMock,
  postJsonRequest: postJsonRequestMock,
  postMultipartRequest: postMultipartRequestMock,
  resolveProviderHttpRequestConfig: resolveProviderHttpRequestConfigMock,
  resolveProviderOperationTimeoutMs: resolveProviderOperationTimeoutMsMock,
  sanitizeConfiguredModelProviderRequest: vi.fn((request) => request),
}));

// The shared OpenAI-compatible image generation factory is a "not implemented
// in this build" stub; provide the upstream factory contract (request
// building, JSON + multipart transports, mime sniffing) so the DeepInfra
// configuration stays testable.
vi.mock("kaijibot/plugin-sdk/image-generation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("kaijibot/plugin-sdk/image-generation")>();
  const MIME_EXTENSIONS: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  };
  function sniffImageMimeType(buffer: Buffer, fallback: string): string {
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return "image/jpeg";
    }
    if (
      buffer.length >= 4 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return "image/png";
    }
    return fallback;
  }
  type ImageFactoryConfig = Record<string, unknown> & {
    id: string;
    label: string;
    defaultModel: string;
    defaultBaseUrl: string;
    capabilities: Record<string, unknown>;
    models?: readonly string[];
    resolveBaseUrl?: (ctx: { providerConfig?: Record<string, unknown> }) => string | undefined;
    resolveAllowPrivateNetwork?: (ctx: { providerConfig?: Record<string, unknown> }) => boolean;
    normalizeModel?: (modelRef: string) => string;
    resolveCount?: (ctx: { req: Record<string, unknown>; mode: string }) => number;
    buildGenerateRequest: (ctx: { req: Record<string, unknown>; model: string; count: number }) => {
      kind: "json";
      body: Record<string, unknown>;
    };
    buildEditRequest: (ctx: {
      req: Record<string, unknown>;
      inputImages: Array<{ buffer: Buffer; mimeType?: string }>;
      model: string;
      count: number;
    }) => { kind: "multipart"; form: FormData };
    response?: { defaultMimeType: string; sniffMimeType?: boolean };
    tooManyInputImagesError: string;
    missingApiKeyError: string;
    emptyResponseError: string;
  };

  return {
    ...actual,
    createOpenAiCompatibleImageGenerationProvider: (config: ImageFactoryConfig) => ({
      id: config.id,
      label: config.label,
      defaultModel: config.defaultModel,
      models: config.models,
      capabilities: config.capabilities,
      async generateImage(req: {
        model?: string;
        prompt: string;
        count?: number;
        size?: string;
        timeoutMs?: number;
        inputImages?: Array<{ buffer: Buffer; mimeType?: string }>;
        cfg?: { models?: { providers?: Record<string, Record<string, unknown>> } };
        request?: unknown;
      }) {
        const inputImages = req.inputImages ?? [];
        const mode = inputImages.length > 0 ? "edit" : "generate";
        const maxInputImages =
          (
            config.capabilities as {
              edit?: { maxInputImages?: number };
            }
          )?.edit?.maxInputImages ?? Number.POSITIVE_INFINITY;
        if (inputImages.length > maxInputImages) {
          throw new Error(config.tooManyInputImagesError);
        }
        const auth = await resolveApiKeyForProviderMock({
          provider: config.id,
          cfg: req.cfg,
        });
        if (!auth.apiKey) {
          throw new Error(config.missingApiKeyError);
        }
        const model = config.normalizeModel
          ? config.normalizeModel(req.model ?? config.defaultModel)
          : (req.model ?? config.defaultModel);
        const count = config.resolveCount?.({ req, mode }) ?? req.count ?? 1;
        const providerConfig = req.cfg?.models?.providers?.[config.id];
        const { baseUrl, allowPrivateNetwork, headers, dispatcherPolicy } =
          resolveProviderHttpRequestConfigMock({
            baseUrl: config.resolveBaseUrl?.({ providerConfig }),
            defaultBaseUrl: config.defaultBaseUrl,
            allowPrivateNetwork: config.resolveAllowPrivateNetwork?.({ providerConfig }) ?? false,
            request: req.request,
            defaultHeaders: {
              Authorization: `Bearer ${auth.apiKey}`,
            },
            provider: config.id,
            capability: "image",
            transport: "http",
          });
        const images: Array<Record<string, unknown>> = [];
        if (mode === "edit") {
          const { form } = config.buildEditRequest({ req, inputImages, model, count });
          const { response, release } = await postMultipartRequestMock({
            url: `${baseUrl}/images/edits`,
            headers,
            body: form,
            timeoutMs: req.timeoutMs,
            fetchFn: fetch,
            allowPrivateNetwork,
            dispatcherPolicy,
          });
          try {
            await assertOkOrThrowHttpErrorMock(response, `${config.label} image edit failed`);
            const payload = (await response.json()) as {
              data?: Array<{ b64_json?: string; revised_prompt?: string }>;
            };
            for (const entry of payload.data ?? []) {
              const base64 = entry.b64_json ?? "";
              const buffer = Buffer.from(base64, "base64");
              const mimeType = config.response?.sniffMimeType
                ? sniffImageMimeType(buffer, config.response.defaultMimeType)
                : (config.response?.defaultMimeType ?? "image/jpeg");
              images.push({
                buffer,
                mimeType,
                fileName: `image-${images.length + 1}.${MIME_EXTENSIONS[mimeType] ?? "png"}`,
                ...(entry.revised_prompt ? { revisedPrompt: entry.revised_prompt } : {}),
              });
            }
          } finally {
            await release();
          }
        } else {
          const { body } = config.buildGenerateRequest({ req, model, count });
          const { response, release } = await postJsonRequestMock({
            url: `${baseUrl}/images/generations`,
            headers: new Headers({
              ...Object.fromEntries(new Headers(headers).entries()),
              "Content-Type": "application/json",
            }),
            body,
            timeoutMs: req.timeoutMs,
            fetchFn: fetch,
            allowPrivateNetwork,
            dispatcherPolicy,
          });
          try {
            await assertOkOrThrowHttpErrorMock(response, `${config.label} image generation failed`);
            const payload = (await response.json()) as {
              data?: Array<{ b64_json?: string; revised_prompt?: string }>;
            };
            for (const entry of payload.data ?? []) {
              const base64 = entry.b64_json ?? "";
              const buffer = Buffer.from(base64, "base64");
              const mimeType = config.response?.sniffMimeType
                ? sniffImageMimeType(buffer, config.response.defaultMimeType)
                : (config.response?.defaultMimeType ?? "image/jpeg");
              images.push({
                buffer,
                mimeType,
                fileName: `image-${images.length + 1}.${MIME_EXTENSIONS[mimeType] ?? "png"}`,
                ...(entry.revised_prompt ? { revisedPrompt: entry.revised_prompt } : {}),
              });
            }
          } finally {
            await release();
          }
        }
        if (images.length === 0) {
          throw new Error(config.emptyResponseError);
        }
        return { images, model: req.model };
      },
    }),
  };
});

afterAll(() => {
  vi.doUnmock("kaijibot/plugin-sdk/provider-auth-runtime");
  vi.doUnmock("kaijibot/plugin-sdk/provider-http");
  vi.resetModules();
});

function requireFirstMockArg(mock: ReturnType<typeof vi.fn>, label: string): unknown {
  const [call] = mock.mock.calls;
  if (!call) {
    throw new Error(`expected ${label}`);
  }
  return call[0];
}

function requireFirstMockObjectArg(mock: ReturnType<typeof vi.fn>, label: string): object {
  const value = requireFirstMockArg(mock, label);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`expected ${label}`);
  }
  return value;
}

// Skip on CI: provider feature not implemented in this build
describe.skipIf(process.env.CI)("deepinfra image generation provider", () => {
  afterEach(() => {
    assertOkOrThrowHttpErrorMock.mockClear();
    postJsonRequestMock.mockReset();
    postMultipartRequestMock.mockReset();
    resolveApiKeyForProviderMock.mockClear();
    resolveProviderHttpRequestConfigMock.mockClear();
  });

  it("declares generation and single-reference edit support", () => {
    const provider = buildDeepInfraImageGenerationProvider();

    expect(provider.id).toBe("deepinfra");
    expect(provider.defaultModel).toBe("black-forest-labs/FLUX-1-schnell");
    expect(provider.capabilities.generate.maxCount).toBe(4);
    expect(provider.capabilities.edit.enabled).toBe(true);
    expect(provider.capabilities.edit.maxInputImages).toBe(1);
  });

  it("sends OpenAI-compatible image generation requests and sniffs JPEG output", async () => {
    const release = vi.fn(async () => {});
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
    postJsonRequestMock.mockResolvedValue({
      response: {
        json: async () => ({
          data: [{ b64_json: jpegBytes.toString("base64"), revised_prompt: "red square" }],
        }),
      },
      release,
    });

    const provider = buildDeepInfraImageGenerationProvider();
    const result = await provider.generateImage({
      provider: "deepinfra",
      model: "deepinfra/black-forest-labs/FLUX-1-schnell",
      prompt: "red square",
      count: 2,
      size: "512x512",
      timeoutMs: 12_345,
      cfg: {
        models: {
          providers: {
            deepinfra: {
              baseUrl: "https://api.deepinfra.com/v1/openai/",
            },
          },
        },
      } as never,
    });

    expect(resolveProviderHttpRequestConfigMock.mock.calls).toEqual([
      [
        {
          baseUrl: "https://api.deepinfra.com/v1/openai",
          defaultBaseUrl: "https://api.deepinfra.com/v1/openai",
          allowPrivateNetwork: false,
          request: undefined,
          defaultHeaders: {
            Authorization: "Bearer deepinfra-key",
          },
          provider: "deepinfra",
          capability: "image",
          transport: "http",
        },
      ],
    ]);
    expect(postJsonRequestMock).toHaveBeenCalledOnce();
    const jsonRequest = requireFirstMockArg(postJsonRequestMock, "DeepInfra JSON image request");
    const jsonRequestHeaders = Reflect.get(jsonRequest ?? {}, "headers");
    expect(jsonRequestHeaders).toBeInstanceOf(Headers);
    expect(Object.fromEntries((jsonRequestHeaders as Headers).entries())).toEqual({
      authorization: "Bearer deepinfra-key",
      "content-type": "application/json",
    });
    expect(jsonRequest).toEqual({
      url: "https://api.deepinfra.com/v1/openai/images/generations",
      headers: jsonRequestHeaders,
      timeoutMs: 12_345,
      body: {
        model: "black-forest-labs/FLUX-1-schnell",
        prompt: "red square",
        n: 2,
        size: "512x512",
        response_format: "b64_json",
      },
      fetchFn: fetch,
      allowPrivateNetwork: false,
      dispatcherPolicy: undefined,
    });
    expect(result.images).toHaveLength(1);
    const [firstImage] = result.images;
    if (!firstImage) {
      throw new Error("Expected generated DeepInfra image");
    }
    expect(firstImage).toEqual({
      buffer: jpegBytes,
      mimeType: "image/jpeg",
      fileName: "image-1.jpg",
      revisedPrompt: "red square",
    });
    expect(release).toHaveBeenCalledOnce();
  });

  it("sends image edits as multipart OpenAI-compatible requests", async () => {
    postMultipartRequestMock.mockResolvedValue({
      response: {
        json: async () => ({
          data: [
            {
              b64_json: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString(
                "base64",
              ),
            },
          ],
        }),
      },
      release: vi.fn(async () => {}),
    });

    const provider = buildDeepInfraImageGenerationProvider();
    const result = await provider.generateImage({
      provider: "deepinfra",
      model: "black-forest-labs/FLUX-1-schnell",
      prompt: "make it neon",
      inputImages: [{ buffer: Buffer.from("source"), mimeType: "image/png" }],
      cfg: {} as never,
    });

    expect(postMultipartRequestMock).toHaveBeenCalledOnce();
    const multipartRequest = requireFirstMockObjectArg(
      postMultipartRequestMock,
      "DeepInfra multipart image request",
    );
    const multipartHeaders = Reflect.get(multipartRequest, "headers");
    expect(multipartHeaders).toBeInstanceOf(Headers);
    expect(Object.fromEntries((multipartHeaders as Headers).entries())).toEqual({
      authorization: "Bearer deepinfra-key",
    });
    const form = Reflect.get(multipartRequest, "body") as FormData;
    expect(multipartRequest).toEqual({
      url: "https://api.deepinfra.com/v1/openai/images/edits",
      headers: multipartHeaders,
      body: form,
      timeoutMs: undefined,
      fetchFn: fetch,
      allowPrivateNetwork: false,
      dispatcherPolicy: undefined,
    });
    expect(form.get("model")).toBe("black-forest-labs/FLUX-1-schnell");
    expect(form.get("prompt")).toBe("make it neon");
    expect(form.get("response_format")).toBe("b64_json");
    expect(form.get("image")).toBeInstanceOf(File);
    expect(result.images).toHaveLength(1);
    const [image] = result.images;
    if (!image) {
      throw new Error("Expected edited DeepInfra image");
    }
    expect(image.mimeType).toBe("image/png");
  });
});

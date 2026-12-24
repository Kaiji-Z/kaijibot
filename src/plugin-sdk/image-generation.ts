// Public image-generation helpers and types for provider plugins.

import type {
  GeneratedImageAsset,
  ImageGenerationProvider,
  ImageGenerationProviderCapabilities,
  ImageGenerationRequest,
  ImageGenerationResult,
  ImageGenerationSourceImage,
} from "../image-generation/types.js";
import { extensionForMime } from "../media/mime.js";
import { normalizeOptionalString } from "../shared/string-coerce.js";
import { resolveApiKeyForProvider } from "./provider-auth-runtime.js";
import {
  assertOkOrThrowHttpError,
  postJsonRequest,
  postMultipartRequest,
  resolveProviderHttpRequestConfig,
  sanitizeConfiguredModelProviderRequest,
} from "./provider-http.js";
import type { ModelProviderConfig } from "./provider-model-shared.js";

export type {
  GeneratedImageAsset,
  ImageGenerationProvider,
  ImageGenerationProviderConfiguredContext,
  ImageGenerationResolution,
  ImageGenerationRequest,
  ImageGenerationResult,
  ImageGenerationSourceImage,
} from "../image-generation/types.js";

// ---------------------------------------------------------------------------
// Image asset helpers.
// ---------------------------------------------------------------------------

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
  if (buffer.length >= 4 && buffer.toString("latin1", 0, 4).startsWith("GIF8")) {
    return "image/gif";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("latin1", 0, 4) === "RIFF" &&
    buffer.toString("latin1", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    return "image/bmp";
  }
  return fallback;
}

function imageFileExtension(mimeType: string | undefined): string {
  return extensionForMime(mimeType)?.replace(/^\./u, "") ?? "png";
}

const STRICT_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/u;
const DATA_URL_PATTERN = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/u;

/**
 * Decode a strict standard-base64 payload into a generated image asset.
 * Returns `undefined` for malformed or empty payloads so callers can surface
 * their own malformed-response errors.
 */
export function generatedImageAssetFromBase64(params: {
  base64: string;
  index: number;
  mimeType?: string;
}): GeneratedImageAsset | undefined {
  if (!STRICT_BASE64_PATTERN.test(params.base64)) {
    return undefined;
  }
  const buffer = Buffer.from(params.base64, "base64");
  if (buffer.length === 0) {
    return undefined;
  }
  const mimeType =
    normalizeOptionalString(params.mimeType) ?? sniffImageMimeType(buffer, "image/png");
  return {
    buffer,
    mimeType,
    fileName: `image-${params.index + 1}.${imageFileExtension(mimeType)}`,
  };
}

/**
 * Decode a `data:<mime>;base64,<payload>` URL into a generated image asset.
 * Returns `undefined` for malformed or empty payloads.
 */
export function generatedImageAssetFromDataUrl(params: {
  dataUrl: string;
  index: number;
}): GeneratedImageAsset | undefined {
  const match = DATA_URL_PATTERN.exec(params.dataUrl);
  if (!match) {
    return undefined;
  }
  const buffer = Buffer.from(match[2] ?? "", "base64");
  if (buffer.length === 0) {
    return undefined;
  }
  const mimeType = normalizeOptionalString(match[1]) ?? "image/png";
  return {
    buffer,
    mimeType,
    fileName: `image-${params.index + 1}.${imageFileExtension(mimeType)}`,
  };
}

/** Encode an image buffer as an inline `data:` URL for multimodal payloads. */
export function toImageDataUrl(image: { buffer: Buffer; mimeType?: string }): string {
  const mimeType =
    normalizeOptionalString(image.mimeType) ?? sniffImageMimeType(image.buffer, "image/png");
  return `data:${mimeType};base64,${image.buffer.toString("base64")}`;
}

/**
 * Deterministic upload filename for a reference image sent in a multipart
 * image-edit request (e.g. OpenAI-compatible `/images/edits`).
 */
export function imageSourceUploadFileName(params: {
  image: Pick<ImageGenerationSourceImage, "buffer" | "mimeType" | "fileName">;
  index: number;
}): string {
  const { image, index } = params;
  const fromMime = image.mimeType ? imageFileExtension(image.mimeType) : undefined;
  if (fromMime) {
    return `image-${index + 1}.${fromMime}`;
  }
  const sniffed = image.buffer ? sniffImageMimeType(image.buffer, "") : "";
  if (sniffed) {
    return `image-${index + 1}.${imageFileExtension(sniffed)}`;
  }
  return `image-${index + 1}.png`;
}

// ---------------------------------------------------------------------------
// OpenAI-compatible image generation factory.
// ---------------------------------------------------------------------------

export type OpenAiCompatibleImageRequestSpec =
  | { kind: "json"; body: Record<string, unknown> }
  | { kind: "multipart"; form: FormData };

export type OpenAiCompatibleImageGenerationProviderConfig = {
  id: string;
  label: string;
  aliases?: string[];
  defaultModel: string;
  models?: readonly string[];
  capabilities: ImageGenerationProviderCapabilities;
  defaultBaseUrl: string;
  normalizeModel?: (modelRef: string) => string;
  resolveBaseUrl?: (ctx: { providerConfig?: ModelProviderConfig }) => string | undefined;
  resolveAllowPrivateNetwork?: (ctx: { providerConfig?: ModelProviderConfig }) => boolean;
  /**
   * Merge configured `models.providers.<id>.request` transport overrides
   * (headers/proxy/TLS) into provider HTTP calls.
   */
  useConfiguredRequest?: boolean;
  resolveCount?: (ctx: { req: ImageGenerationRequest; mode: "generate" | "edit" }) => number;
  buildGenerateRequest: (ctx: {
    req: ImageGenerationRequest;
    model: string;
    count: number;
  }) => OpenAiCompatibleImageRequestSpec;
  buildEditRequest: (ctx: {
    req: ImageGenerationRequest;
    inputImages: ImageGenerationSourceImage[];
    model: string;
    count: number;
  }) => OpenAiCompatibleImageRequestSpec;
  response?: { defaultMimeType: string; sniffMimeType?: boolean };
  tooManyInputImagesError: string;
  missingApiKeyError: string;
  emptyResponseError: string;
  failureLabels?: { generate: string; edit: string };
};

type OpenAiImageResponseEntry = { b64_json?: unknown; revised_prompt?: unknown };
type OpenAiImageResponse = { data?: OpenAiImageResponseEntry[] };

function decodeOpenAiImageAssets(
  payload: OpenAiImageResponse,
  options: { defaultMimeType: string; sniffMimeType: boolean },
): GeneratedImageAsset[] {
  const images: GeneratedImageAsset[] = [];
  for (const entry of payload.data ?? []) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const base64 = typeof entry.b64_json === "string" ? entry.b64_json : "";
    if (!base64) {
      continue;
    }
    const buffer = Buffer.from(base64, "base64");
    if (buffer.length === 0) {
      continue;
    }
    const mimeType = options.sniffMimeType
      ? sniffImageMimeType(buffer, options.defaultMimeType)
      : options.defaultMimeType;
    const revisedPrompt = normalizeOptionalString(entry.revised_prompt);
    images.push({
      buffer,
      mimeType,
      fileName: `image-${images.length + 1}.${imageFileExtension(mimeType)}`,
      ...(revisedPrompt ? { revisedPrompt } : {}),
    });
  }
  return images;
}

/**
 * Build an OpenAI-compatible `/images/generations` + `/images/edits` image
 * generation provider. JSON generation requests and multipart edit requests
 * share the same auth, base-URL resolution, and b64_json response decoding so
 * every provider on this factory behaves identically at the HTTP layer.
 */
export function createOpenAiCompatibleImageGenerationProvider(
  config: OpenAiCompatibleImageGenerationProviderConfig,
): ImageGenerationProvider {
  const provider: ImageGenerationProvider = {
    id: config.id,
    ...(config.aliases ? { aliases: config.aliases } : {}),
    label: config.label,
    defaultModel: config.defaultModel,
    ...(config.models ? { models: [...config.models] } : {}),
    capabilities: config.capabilities,
    async generateImage(req: ImageGenerationRequest): Promise<ImageGenerationResult> {
      const inputImages = req.inputImages ?? [];
      const mode = inputImages.length > 0 ? "edit" : "generate";
      const maxInputImages = config.capabilities.edit.maxInputImages ?? Number.POSITIVE_INFINITY;
      if (inputImages.length > maxInputImages) {
        throw new Error(config.tooManyInputImagesError);
      }
      const auth = await resolveApiKeyForProvider({
        provider: config.id,
        cfg: req.cfg,
        agentDir: req.agentDir,
        store: req.authStore,
      });
      if (!auth.apiKey) {
        throw new Error(config.missingApiKeyError);
      }
      const model = config.normalizeModel
        ? config.normalizeModel(req.model ?? config.defaultModel)
        : (req.model ?? config.defaultModel);
      const count = config.resolveCount?.({ req, mode }) ?? req.count ?? 1;
      const providerConfig: ModelProviderConfig | undefined =
        req.cfg?.models?.providers?.[config.id];
      const { baseUrl, allowPrivateNetwork, headers, dispatcherPolicy } =
        resolveProviderHttpRequestConfig({
          baseUrl: config.resolveBaseUrl?.({ providerConfig }),
          defaultBaseUrl: config.defaultBaseUrl,
          allowPrivateNetwork: config.resolveAllowPrivateNetwork?.({ providerConfig }) ?? false,
          request: config.useConfiguredRequest
            ? sanitizeConfiguredModelProviderRequest(providerConfig?.request)
            : undefined,
          defaultHeaders: {
            Authorization: `Bearer ${auth.apiKey}`,
          },
          provider: config.id,
          capability: "image",
          transport: "http",
        });
      const spec =
        mode === "edit"
          ? config.buildEditRequest({ req, inputImages, model, count })
          : config.buildGenerateRequest({ req, model, count });
      const url = mode === "edit" ? `${baseUrl}/images/edits` : `${baseUrl}/images/generations`;
      const failureLabel = config.failureLabels?.[mode] ?? `${config.label} image ${mode} failed`;

      const posted =
        spec.kind === "multipart"
          ? await postMultipartRequest({
              url,
              headers,
              body: spec.form,
              timeoutMs: req.timeoutMs,
              fetchFn: fetch,
              allowPrivateNetwork,
              dispatcherPolicy,
            })
          : await postJsonRequest({
              url,
              headers: new Headers({
                ...Object.fromEntries(new Headers(headers).entries()),
                "Content-Type": "application/json",
              }),
              body: spec.body,
              timeoutMs: req.timeoutMs,
              fetchFn: fetch,
              allowPrivateNetwork,
              dispatcherPolicy,
            });
      const { response, release } = posted;
      try {
        await assertOkOrThrowHttpError(response, failureLabel);
        const payload = (await response.json()) as OpenAiImageResponse;
        const images = decodeOpenAiImageAssets(payload, {
          defaultMimeType: config.response?.defaultMimeType ?? "image/jpeg",
          sniffMimeType: config.response?.sniffMimeType ?? false,
        });
        if (images.length === 0) {
          throw new Error(config.emptyResponseError);
        }
        return { images, model };
      } finally {
        await release();
      }
    },
  };
  return provider;
}

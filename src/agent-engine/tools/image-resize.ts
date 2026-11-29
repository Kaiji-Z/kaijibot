/**
 * Image resize for the read tool, following the strategy of pi-coding-agent
 * 0.79.4 (`dist/utils/image-resize-core.js`, MIT License, Copyright Mario
 * Zechner, https://github.com/earendil-works/pi): an image within the limits is
 * returned as it is, a larger one is scaled down and encoded as PNG or JPEG
 * until the base64 payload fits.
 *
 * pi decodes and encodes with Photon (Rust/WASM), a dependency of pi that
 * KaijiBot never declared. The encoders here are KaijiBot's own
 * (`src/media/image-ops.ts`), so an image that has to be resized comes out with
 * different bytes than it did with pi; the limits are pi's. The media module
 * also refuses images above its input pixel limit, which pi resized: those are
 * reported as not resizable.
 */

export interface ImageResizeOptions {
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
  jpegQuality?: number;
}

export interface ResizedImage {
  /** The image as base64. */
  data: string;
  mimeType: string;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  wasResized: boolean;
}

// 4.5MB of base64 payload. Provides headroom below Anthropic's 5MB limit.
const DEFAULT_MAX_BYTES = 4.5 * 1024 * 1024;
const DEFAULT_OPTIONS = {
  maxWidth: 2000,
  maxHeight: 2000,
  maxBytes: DEFAULT_MAX_BYTES,
  jpegQuality: 80,
};

/** Length of the base64 text that encodes `byteLength` bytes. */
function base64Length(byteLength: number): number {
  return Math.ceil(byteLength / 3) * 4;
}

/**
 * Resize an image to fit within the specified max dimensions and encoded file size.
 * Returns null if the image cannot be resized below maxBytes.
 *
 * Strategy for staying under maxBytes:
 * 1. First resize to maxWidth/maxHeight
 * 2. Try both PNG and JPEG formats; the first candidate that fits is returned
 * 3. If still too large, try JPEG with decreasing quality
 * 4. If still too large, progressively reduce dimensions until 1x1
 */
export async function resizeImage(
  inputBytes: Uint8Array,
  mimeType: string,
  options?: ImageResizeOptions,
): Promise<ResizedImage | null> {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const buffer = Buffer.from(inputBytes);
  try {
    const { getImageMetadata, resizeToJpeg, resizeToPng } =
      await import("../../media/image-ops.js");
    const metadata = await getImageMetadata(buffer);
    if (!metadata) {
      return null;
    }
    const originalWidth = metadata.width;
    const originalHeight = metadata.height;
    const format = mimeType.split("/")[1] ?? "png";
    // Check if already within all limits (dimensions AND encoded size)
    if (
      originalWidth <= opts.maxWidth &&
      originalHeight <= opts.maxHeight &&
      base64Length(buffer.byteLength) < opts.maxBytes
    ) {
      return {
        data: buffer.toString("base64"),
        mimeType: mimeType || `image/${format}`,
        originalWidth,
        originalHeight,
        width: originalWidth,
        height: originalHeight,
        wasResized: false,
      };
    }

    // Calculate initial dimensions respecting max limits
    let targetWidth = originalWidth;
    let targetHeight = originalHeight;
    if (targetWidth > opts.maxWidth) {
      targetHeight = Math.round((targetHeight * opts.maxWidth) / targetWidth);
      targetWidth = opts.maxWidth;
    }
    if (targetHeight > opts.maxHeight) {
      targetWidth = Math.round((targetWidth * opts.maxHeight) / targetHeight);
      targetHeight = opts.maxHeight;
    }

    const qualitySteps = [...new Set([opts.jpegQuality, 85, 70, 55, 40])];
    let currentWidth = targetWidth;
    let currentHeight = targetHeight;
    while (true) {
      // The encoders fit the image inside a square; the two limits are both
      // squares unless a caller narrows one of them.
      const maxSide = Math.max(currentWidth, currentHeight);
      const candidates: Array<{ mimeType: string; encode: () => Promise<Buffer> }> = [
        { mimeType: "image/png", encode: () => resizeToPng({ buffer, maxSide }) },
        ...qualitySteps.map((quality) => ({
          mimeType: "image/jpeg",
          encode: () => resizeToJpeg({ buffer, maxSide, quality }),
        })),
      ];
      for (const candidate of candidates) {
        const encoded = await candidate.encode();
        if (base64Length(encoded.byteLength) < opts.maxBytes) {
          const encodedSize = await getImageMetadata(encoded);
          return {
            data: encoded.toString("base64"),
            mimeType: candidate.mimeType,
            originalWidth,
            originalHeight,
            width: encodedSize?.width ?? currentWidth,
            height: encodedSize?.height ?? currentHeight,
            wasResized: true,
          };
        }
      }
      if (currentWidth === 1 && currentHeight === 1) {
        break;
      }
      const nextWidth = currentWidth === 1 ? 1 : Math.max(1, Math.floor(currentWidth * 0.75));
      const nextHeight = currentHeight === 1 ? 1 : Math.max(1, Math.floor(currentHeight * 0.75));
      if (nextWidth === currentWidth && nextHeight === currentHeight) {
        break;
      }
      currentWidth = nextWidth;
      currentHeight = nextHeight;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Format a dimension note for resized images.
 * This helps the model understand the coordinate mapping.
 */
export function formatDimensionNote(result: ResizedImage): string | undefined {
  if (!result.wasResized) {
    return undefined;
  }
  const scale = result.originalWidth / result.width;
  return `[Image: original ${result.originalWidth}x${result.originalHeight}, displayed at ${result.width}x${result.height}. Multiply coordinates by ${scale.toFixed(2)} to map to original image.]`;
}

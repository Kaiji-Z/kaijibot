// The attachment half of the old UI's send path (T2.5), extracted from
// ui/src/ui/controllers/chat.ts:138-264 (2026-12-20): images are read as data URLs, shown as
// previews, and go out as `chat.send` `attachments: [{type:"image", mimeType, content}]`.

export type Attachment = {
  id: string;
  name: string;
  dataUrl: string;
};

/**
 * The most the gateway takes of one image, in bytes as decoded (chat-parity C7, 2026-12-28):
 * `chat.send` hands `parseMessageWithAttachments` a `maxBytes` of 5,000,000
 * (src/gateway/server-methods/chat.ts) and refuses the whole request over it. The box says so
 * before the file is read; keep the two numbers the same.
 */
export const MAX_IMAGE_BYTES = 5_000_000;

/** Why a picked file cannot go out as an attachment — the gateway takes images only, up to the
 *  limit above. A file that is not an image is named so even when it is also too large: that is
 *  its bigger problem. */
export function attachmentProblem(file: File): "too-large" | "not-image" | null {
  if (!file.type.startsWith("image/")) {
    return "not-image";
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return "too-large";
  }
  return null;
}

/** The size as a reader expects it: decimal megabytes (the gateway counts bytes). A size
 *  counts UP to a tenth — a file a byte over the limit must never read as "5.0 MB" — and a
 *  limit counts DOWN, so the two can never read as equal while the size is the larger. */
export function megabytes(bytes: number, rounding: "up" | "down" = "up"): string {
  const tenths = rounding === "up" ? Math.ceil(bytes / 100_000) : Math.floor(bytes / 100_000);
  return `${(tenths / 10).toFixed(1)} MB`;
}

/** Room for the frame around the images and the words: the request's keys and ids. */
const FRAME_ENVELOPE_BYTES = 1024;

/**
 * An upper bound on the bytes one `chat.send` frame takes on the wire (chat-parity C7,
 * 2026-12-28): every image's base64 (a byte a character), the words as JSON escapes them (a
 * character is at most six bytes) and the envelope. Each image within the gateway's 5 MB can
 * still be too much together — the gateway's socket takes a frame of up to the
 * `policy.maxPayload` bytes it announced at hello and closes on a bigger one, with nothing said
 * but "gateway closed (1009)". Never smaller than the real frame, so a frame this admits goes
 * through; one it refuses might just have fitted, by the width of the envelope.
 */
export function frameBytesOf(attachments: Attachment[], message: string): number {
  let bytes = FRAME_ENVELOPE_BYTES + message.length * 6;
  for (const attachment of attachments) {
    bytes += dataUrlToBase64(attachment.dataUrl)?.content.length ?? 0;
  }
  return bytes;
}

function dataUrlToBase64(dataUrl: string): { content: string; mimeType: string } | null {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!match) {
    return null;
  }
  return { mimeType: match[1] ?? "", content: match[2] ?? "" };
}

/** Reads one image file into a data URL (the old UI's preview flow). */
export function readAttachmentFile(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl.startsWith("data:")) {
        reject(new Error("unreadable file"));
        return;
      }
      resolve({
        id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        dataUrl,
      });
    });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("read failed")));
    reader.readAsDataURL(file);
  });
}

/** `chat.send`'s attachment shape: base64 with the mime type (live capture 2026-12-19). */
export function buildApiAttachments(
  attachments: Attachment[],
): Array<Record<string, string>> | undefined {
  if (attachments.length === 0) {
    return undefined;
  }
  const out: Array<Record<string, string>> = [];
  for (const attachment of attachments) {
    const parsed = dataUrlToBase64(attachment.dataUrl);
    if (parsed) {
      out.push({ type: "image", mimeType: parsed.mimeType, content: parsed.content });
    }
  }
  return out.length > 0 ? out : undefined;
}

/** `stt.transcribe`'s audio argument (ui/src/ui/controllers/chat.ts:383). */
export async function blobToBase64Content(
  blob: Blob,
): Promise<{ audioBase64: string; mimeType?: string }> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () =>
      resolve(typeof reader.result === "string" ? reader.result : ""),
    );
    reader.addEventListener("error", () => reject(reader.error ?? new Error("read failed")));
    reader.readAsDataURL(blob);
  });
  const parsed = dataUrlToBase64(dataUrl);
  if (!parsed) {
    throw new Error("unreadable audio");
  }
  return { audioBase64: parsed.content, mimeType: blob.type || undefined };
}

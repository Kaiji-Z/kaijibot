// The attachment half of the old UI's send path (T2.5), extracted from
// ui/src/ui/controllers/chat.ts:138-264 (2026-12-20): images are read as data URLs, shown as
// previews, and go out as `chat.send` `attachments: [{type:"image", mimeType, content}]`.
// Documents (D5 of .goal/SPEC-docs-attachments.md, 2026-12-29) go the same way as
// `{type:"document", mimeType, fileName, content}`, and the gateway reads their text.

export type Attachment = {
  id: string;
  name: string;
  dataUrl: string;
  /** An image, shown as a picture; or a document, shown as a block with its name (2026-12-29). */
  kind?: "image" | "document";
  /** Bytes as on disk; a document shows it. */
  size?: number;
  /** What the item tells the gateway: the browser's type, or the name's when it gave none. */
  mimeType?: string;
};

/** The two office containers, as the gateway names them. */
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * The documents the gateway reads, the same list as `src/gateway/chat-attachment-document.ts`:
 * plain text, Markdown, HTML, CSV, JSON, PDF, Word and Excel. A browser gives `.md` and `.docx`
 * no type at all, so the name is what decides for them; a type is trusted only when the name
 * says nothing (a `.zip` that claims to be text is not a document).
 */
const DOCUMENT_EXTENSIONS: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".html": "text/html",
  ".htm": "text/html",
  ".csv": "text/csv",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".docx": DOCX_MIME,
  ".xlsx": XLSX_MIME,
};
const DOCUMENT_MIMES: ReadonlySet<string> = new Set(Object.values(DOCUMENT_EXTENSIONS));

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
}

/** What the file picker offers: every kind the gateway takes. */
export const ATTACHMENT_ACCEPT = [
  "image/*",
  ...Object.keys(DOCUMENT_EXTENSIONS),
  ...DOCUMENT_MIMES,
].join(",");

/**
 * The most the gateway takes of one image, in bytes as decoded (chat-parity C7, 2026-12-28):
 * `chat.send` hands `parseMessageWithAttachments` a `maxBytes` of 5,000,000
 * (src/gateway/server-methods/chat.ts) and refuses the whole request over it. The box says so
 * before the file is read; keep the two numbers the same.
 */
export const MAX_ATTACHMENT_BYTES = 5_000_000;

/** How the picked file goes out; the gateway's own reading of the bytes comes after. */
export function attachmentKind(file: File): "image" | "document" | null {
  if (file.type.startsWith("image/")) {
    return "image";
  }
  const byName = DOCUMENT_EXTENSIONS[extensionOf(file.name)];
  if (byName) {
    return "document";
  }
  return extensionOf(file.name) === "" && DOCUMENT_MIMES.has(file.type) ? "document" : null;
}

/** The mime an item tells the gateway: the browser's, else the name's, else what the file is. */
export function attachmentMimeType(file: File): string {
  return file.type || DOCUMENT_EXTENSIONS[extensionOf(file.name)] || "application/octet-stream";
}

/** Why a picked file cannot go out as an attachment — the gateway takes images and documents,
 *  each up to the limit above. A kind it does not take is named so even when the file is also
 *  too large: that is its bigger problem. */
export function attachmentProblem(file: File): "too-large" | "unsupported" | null {
  if (attachmentKind(file) === null) {
    return "unsupported";
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return "too-large";
  }
  return null;
}

/** A file's size as a person reads it: `14 B`, `1.5 KB`, `4.8 MB` (binary steps, one decimal). */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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

/** A data URL taken apart. An image needs its mime from here; a document carries its own, so
 *  a data URL with none (`data:;base64,…`, what a browser makes of a `.md`) still reads. */
function dataUrlToBase64(
  dataUrl: string,
  params: { allowEmptyMime?: boolean } = {},
): { content: string; mimeType: string } | null {
  const match = /^data:([^;]*);base64,(.+)$/.exec(dataUrl);
  if (!match) {
    return null;
  }
  const mimeType = match[1] ?? "";
  if (mimeType === "" && !params.allowEmptyMime) {
    return null;
  }
  return { mimeType, content: match[2] ?? "" };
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
        kind: attachmentKind(file) ?? "document",
        size: file.size,
        mimeType: attachmentMimeType(file),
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
    const parsed = dataUrlToBase64(attachment.dataUrl, {
      allowEmptyMime: attachment.kind === "document",
    });
    if (!parsed) {
      continue;
    }
    if (attachment.kind === "document") {
      out.push({
        type: "document",
        mimeType: attachment.mimeType || parsed.mimeType,
        fileName: attachment.name,
        content: parsed.content,
      });
    } else {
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

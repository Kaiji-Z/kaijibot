// The attachment half of the old UI's send path (T2.5), extracted from
// ui/src/ui/controllers/chat.ts:138-264 (2026-12-20): images are read as data URLs, shown as
// previews, and go out as `chat.send` `attachments: [{type:"image", mimeType, content}]`.

export type Attachment = {
  id: string;
  name: string;
  dataUrl: string;
};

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

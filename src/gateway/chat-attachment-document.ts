import type { KaijiBotConfig } from "../config/types.js";
import { renderFileContextBlock } from "../media/file-context.js";
import {
  DEFAULT_INPUT_FILE_MAX_CHARS,
  extractFileContentFromSource,
  resolveInputFileLimits,
} from "../media/input-files.js";
import { detectMime } from "../media/mime.js";
import { extractOfficeText, isOfficeMime, XLSX_MIME } from "../media/office-extract.js";
import { wrapExternalContent } from "../security/external-content.js";

/**
 * A document sent as an attachment (D1–D4 of .goal/SPEC-docs-attachments.md).
 *
 * An attachment item marked `type: "document"` is read here: its text is extracted and handed to
 * the model as an untrusted file block after the user's words — the way a file attached in a
 * channel is (`media-understanding/apply.ts`). The formats are the six
 * `extractFileContentFromSource` already reads — plain text, Markdown, HTML, CSV, JSON and PDF —
 * and, since 2026-12-29, Word and Excel (`src/media/office-extract.ts`).
 *
 * The stored turn keeps the whole block (a later "and the second paragraph?" is answered from
 * it); what a person is shown is the one line in front of it, `DOCUMENT_MARKER_PREFIX` — the
 * surfaces that show a stored turn take the block back off (`shared/attachment-markers.ts`).
 */

/** The `type` of an attachment item that is a document. */
export const DOCUMENT_ATTACHMENT_TYPE = "document";

/** How the gateway marks a document in the text it hands the model. */
export const DOCUMENT_MARKER_PREFIX = "[document attached: ";

/** What the text of one document is cut at; the block says so when it was. */
export const DOCUMENT_MAX_CHARS = DEFAULT_INPUT_FILE_MAX_CHARS;

export type AttachedDocument = {
  /** The file's name, as the block is labeled. */
  name: string;
  mimeType: string;
  /** How many characters of the text the block carries. */
  chars: number;
  truncated: boolean;
};

export function isDocumentAttachmentType(type: unknown): boolean {
  return type === DOCUMENT_ATTACHMENT_TYPE;
}

/**
 * `gateway.attachments.documents` — on unless the config sets it to `false` (operator decision
 * 2026-12-29, before the Control UI learned to send documents: a person who attaches one on the
 * phone gets it read, without a config edit).
 */
export function resolveDocumentAttachmentsEnabled(cfg: KaijiBotConfig | undefined): boolean {
  return cfg?.gateway?.attachments?.documents !== false;
}

/** Names `detectMime` has no entry for, by extension. */
const MIME_BY_NAME: Record<string, string> = {
  ".markdown": "text/markdown",
};

function isImageMime(mime: string | undefined): boolean {
  return typeof mime === "string" && mime.startsWith("image/");
}

/** One line, whatever the name carries: a line break or a bracket would end the marker early. */
function markerNameOf(name: string): string {
  return name.replace(/[[\]\r\n\t]/g, " ") || "document";
}

/**
 * Reads one document. `buffer` is the decoded attachment, already size-checked by the caller.
 * Every refusal is an `Error` with the file's name in it — a client error (4xx); nothing here
 * is an infrastructure fault.
 */
export async function readDocumentAttachment(params: {
  name: string;
  /** The mime the client declared; the file's bytes and name are believed first. */
  declaredMime: string | undefined;
  buffer: Buffer;
  /** The same limit the caller checks the size against. */
  maxBytes: number;
}): Promise<{ block: string; document: AttachedDocument }> {
  const { name, buffer } = params;

  // A byte-order mark says UTF-16, whose ASCII text is full of NUL bytes.
  const utf16 =
    buffer[0] === 0xff && buffer[1] === 0xfe
      ? "utf-16le"
      : buffer[0] === 0xfe && buffer[1] === 0xff
        ? "utf-16be"
        : undefined;

  // The bytes first (a PDF, an image, a docx's zip container), then the name (a browser gives
  // `.md` no mime at all), then what was declared.
  const limits = resolveInputFileLimits();
  // A UTF-16 file's mark (`FF FE`) is a false match for other formats' magic: its type is
  // taken from its name and what was declared, never from its bytes.
  const mimeType = utf16
    ? ((await detectMime({ headerMime: params.declaredMime, filePath: name })) ?? "text/plain")
    : ((await detectMime({ buffer, headerMime: params.declaredMime, filePath: name })) ??
      MIME_BY_NAME[name.slice(name.lastIndexOf(".")).toLowerCase()]);
  if (mimeType && isImageMime(mimeType)) {
    throw new Error(
      `attachment ${name}: this file is an image (${mimeType}); attach it as an image`,
    );
  }
  const office = isOfficeMime(mimeType);
  if (!mimeType || (!office && !limits.allowedMimes.has(mimeType))) {
    throw new Error(
      `attachment ${name}: unsupported file type${mimeType ? ` (${mimeType})` : ""}; ` +
        "supported are plain text, Markdown, HTML, CSV, JSON, PDF, Word and Excel",
    );
  }

  // Only a text format is expected to be free of NUL bytes; a PDF and the office containers are
  // binary by nature.
  if (mimeType !== "application/pdf" && !utf16 && !office) {
    const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
    if (sample.includes(0)) {
      throw new Error(`attachment ${name}: not a text file (binary content)`);
    }
  }

  // Word and Excel: the words out of the zip they are (`src/media/office-extract.ts`); a file
  // that is not what its name says is refused in the same words as any other.
  const text = office
    ? await extractOfficeText(buffer, mimeType)
        .then((extracted) => extracted.text)
        .catch((error: unknown) => {
          throw new Error(`attachment ${name}: ${String(error)}`);
        })
    : ((
        await extractFileContentFromSource({
          source: {
            type: "base64",
            data: buffer.toString("base64"),
            mediaType: utf16 ? `${mimeType}; charset=${utf16}` : mimeType,
            filename: name,
          },
          limits: {
            ...limits,
            maxBytes: params.maxBytes,
            // The whole text, so the cut below can say how much was left out.
            maxChars: Number.MAX_SAFE_INTEGER,
            // The PDF is read for its text only, never rendered to images — a scanned page
            // has none to give, and says so below.
            pdf: { ...limits.pdf, minTextChars: 0 },
          },
        })
      ).text ?? "");
  if (!text.trim()) {
    const kind = office
      ? mimeType === XLSX_MIME
        ? "Excel workbook"
        : "Word document"
      : mimeType === "application/pdf"
        ? "PDF"
        : null;
    throw new Error(
      kind
        ? `attachment ${name}: no text could be extracted from this ${kind}${kind === "PDF" ? " (it may be a scan)" : ""}`
        : `attachment ${name}: the file is empty`,
    );
  }

  const truncated = text.length > DOCUMENT_MAX_CHARS;
  const shown = truncated ? text.slice(0, DOCUMENT_MAX_CHARS) : text;
  // Untrusted, as a channel's file is: no warning block of its own — the marker pair is the boundary.
  const content = wrapExternalContent(shown, { source: "unknown", includeWarning: false });
  return {
    block: `${DOCUMENT_MARKER_PREFIX}${markerNameOf(name)}]\n${renderFileContextBlock({
      filename: name,
      fallbackName: "document",
      mimeType,
      content: truncated
        ? `${content}\n\n[truncated: the file has ${text.length} characters; only the first ${DOCUMENT_MAX_CHARS} are shown.]`
        : content,
    })}`,
    document: { name: markerNameOf(name), mimeType, chars: shown.length, truncated },
  };
}

/** The user's words, then each document's block. */
export function appendDocumentBlocks(message: string, blocks: string[]): string {
  if (blocks.length === 0) {
    return message;
  }
  const base = message.trim();
  return base ? `${base}\n\n${blocks.join("\n\n")}` : blocks.join("\n\n");
}

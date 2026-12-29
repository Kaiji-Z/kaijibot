/**
 * The marker the gateway writes into a user's stored turn when the model cannot take images:
 * `[image attached: /…/media/inbound/<id>.png]` (`chat-attachments.ts`; `run/images.ts` when a
 * run fails over to a text-only model). The agent reads the path to call the image tool, so the
 * marker stays in the stored turn. What a person is shown needs only to know an image was
 * attached — the bubble used to show the gateway's own directory (2026-12-28).
 *
 * The model-facing marker is never rewritten in the transcript; every surface that shows a
 * stored user turn runs this next to its other strips (the gateway's `stripEnvelopeFromMessage`,
 * the Control UI's `stripUserTurn`), the way the per-turn context comes off.
 */
const MARKER_RE = /\[image attached:[^\]\n]*\]/g;

/** What a stored turn shows in place of the marker: no path. */
export const IMAGE_ATTACHMENT_MARKER = "[image attached]";

/** Every image marker in `text` without its path; the same string when there is none. */
export function collapseImageAttachmentMarkers(text: string): string {
  if (!text.includes("[image attached:")) {
    return text;
  }
  return text.replace(MARKER_RE, IMAGE_ATTACHMENT_MARKER);
}

/**
 * A document a client attached (`gateway/chat-attachment-document.ts`) stands in the stored turn
 * as a marker line followed by its whole text in a file block — up to 200,000 characters a person
 * already has on their disk. The marker line is what a person reads; the model keeps the text.
 */
const DOCUMENT_BLOCK_RE = /\[document attached: [^\n]*?\]\n<file\b[^>]*>[\s\S]*?<\/file>/g;

/** Every document block in `text` down to its marker line; the same string when there is none. */
export function collapseDocumentBlocks(text: string): string {
  if (!text.includes("[document attached: ")) {
    return text;
  }
  return text.replace(DOCUMENT_BLOCK_RE, (block) => block.slice(0, block.indexOf("]\n") + 1));
}

/**
 * What a stored user turn shows once its attachments are named and not shown: image markers
 * without their paths, document blocks down to their marker lines.
 */
export function collapseAttachmentMarkers(text: string): string {
  return collapseDocumentBlocks(collapseImageAttachmentMarkers(text));
}

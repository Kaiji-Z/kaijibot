// The clipboard, with the way back. `navigator.clipboard` exists only in a secure context —
// HTTPS, or loopback — so a phone that opens the gateway by its LAN address over plain http has
// none, and a copy there used to do nothing at all (found 2026-12-27, reading code-copy.ts).

/** Off the page, and out of the tab order: the text goes through it, and it is gone again. */
const FALLBACK_CLASS = "clipboard-fallback";

/** Writes `text` to the clipboard; resolves `false` when it could not be written. */
export async function copyText(text: string): Promise<boolean> {
  const write = typeof navigator === "undefined" ? undefined : navigator.clipboard?.writeText(text);
  if (write) {
    try {
      await write;
      return true;
    } catch {
      // Refused (a permission, a focused document's policy): the old way may still work.
    }
  }
  return copyBySelection(text);
}

/** The way before the clipboard API: a box holding the text, selected, and `copy`. */
function copyBySelection(text: string): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.className = FALLBACK_CLASS;
  box.setAttribute("aria-hidden", "true");
  box.tabIndex = -1;
  document.body.appendChild(box);
  try {
    box.select();
    box.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    box.remove();
  }
}

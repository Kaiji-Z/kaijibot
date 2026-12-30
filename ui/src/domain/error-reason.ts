// The raw reason behind a failed request, as one line a reader can recognise. A store keeps
// this (never a translated sentence — the locale can change under it); the page puts its own
// words in front.

/** How much of the raw reason is kept: enough to recognise it, not a stack trace over a card. */
const REASON_CAP = 160;

export function errorReasonText(error: unknown): string {
  // `String(new Error("Error: x"))` carries the prefix twice, and an error class puts its own
  // name in front (`GatewayRequestError: …`); the reader gets neither.
  const text = String(error)
    .replace(/^([\w$]*Error:\s*)+/, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > REASON_CAP ? `${text.slice(0, REASON_CAP)}…` : text;
}

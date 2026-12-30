import { errorReasonText } from "../../domain/error-reason.ts";
import type { StepTranslator } from "../../domain/run-steps.ts";
import { GatewayRequestError } from "../../gateway/gateway.ts";

// N4 (.goal/SPEC-needs-you-activity.md §3): an action that failed is said in the reader's words
// first — what happened — and the raw reason after it, never the raw reason alone. Three things
// can happen to an action: the gateway refused it, it never left (no connection), or something
// else broke.

/** Not connected: the request never left — the connection's own words, or a fetch that failed.
 *  Takes the error itself or the raw reason a store kept of it. */
export function looksUnsent(error: unknown): boolean {
  if (error instanceof GatewayRequestError) {
    return false;
  }
  const text = String(error).toLowerCase();
  return (
    text.includes("not connected") ||
    text.includes("failed to fetch") ||
    text.includes("networkerror") ||
    text.includes("websocket is not connected") ||
    text.includes("socket is not connected") ||
    text.includes("socket closed") ||
    text.includes("disconnected")
  );
}

export function describeActionError(error: unknown, t: StepTranslator): string {
  let reason: string;
  if (looksUnsent(error)) {
    reason = t("error.notConnected");
  } else if (error instanceof GatewayRequestError) {
    reason = t("error.gatewayRefused", { reason: errorReasonText(error.message) });
  } else {
    reason = t("error.unknown", { reason: errorReasonText(error) });
  }
  return t("error.actionFailed", { reason });
}

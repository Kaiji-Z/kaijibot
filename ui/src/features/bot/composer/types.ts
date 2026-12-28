// The composer's public shapes, out of Composer.tsx (2026-12-28) so the sibling modules
// (panels, local commands) and the page share them without importing the component.

export type ComposerMode = "send" | "steer" | "queue";

export type SendOutcome =
  | { kind: "sent" }
  | { kind: "new-topic" }
  | { kind: "reset" }
  /** Nothing went out: the box keeps its text (a confirm is waiting for the second tap). */
  | { kind: "held" }
  | { kind: "failed"; error: string };

/** What becomes of a message that starts a turn (spec §14.5 发出即显示). */
export type SubmitPhase = "sending" | "sent" | "failed";

export type SubmitInfo = {
  text: string;
  /** This send's own id — the same string is its `chat.send` idempotency key. */
  sendId: string;
  /** The run the gateway started for it; null when the request does not say. */
  runId: string | null;
  /** A steer: it joins the turn in progress instead of starting one. */
  steer: boolean;
};

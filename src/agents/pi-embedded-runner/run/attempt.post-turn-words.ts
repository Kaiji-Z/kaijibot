import type { AgentMessage } from "../../../agent-engine/types.js";
import { storedUserWords } from "../../../hooks/bundled/session-memory/transcript.js";

/**
 * The words of a turn for the readers that come after it — persona extraction and fragment
 * collection, which `attempt.ts` fires once a user's turn is over.
 *
 * The turn the run holds is the model's copy of it: the sender block, the per-turn context and
 * the stamp in front of what the user typed, and a document they attached in full behind it —
 * up to 200,000 characters a person has on their disk, which once filled the whole window below
 * and pushed the user's own last sentence out of it (2026-12-29). Those readers ask what THE
 * USER said, so a user row goes through `storedUserWords`, like every transcript read
 * afterwards: a document stays as its marker line, an image without the gateway's directory. An
 * assistant row is the assistant's words as they are.
 */

/** How much of each side's words the readers are given, from the end. */
const MAX_WORDS_CHARS = 2000;

function extractText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter(
      (p): p is { type: string; text: string } =>
        p &&
        typeof p === "object" &&
        typeof p.text === "string" &&
        (p.type === "text" || p.type === "output_text" || p.type === "input_text"),
    )
    .map((p) => p.text)
    .join(" ");
}

export function postTurnWords(turnSnapshot: readonly AgentMessage[]): {
  userText: string;
  assistantText: string;
} {
  const textOf = (message: AgentMessage): string =>
    extractText((message as unknown as Record<string, unknown>).content);
  const userText = turnSnapshot
    .filter((m) => m.role === "user")
    .map((m) => storedUserWords(textOf(m)))
    .join(" ")
    .slice(-MAX_WORDS_CHARS);
  const assistantText = turnSnapshot
    .filter((m) => m.role === "assistant")
    .map(textOf)
    .join(" ")
    .slice(-MAX_WORDS_CHARS);
  return { userText, assistantText };
}

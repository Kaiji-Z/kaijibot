// How much of a thought's text the page holds while it streams, and shows once it has landed
// (spec §5.11: the bus buffer stays bounded; the global stores never see a delta). The count on
// the row is of everything that streamed — the window is only what is kept, and the row says so.
export const THINKING_WINDOW_CHARS = 4000;

/** The last [THINKING_WINDOW_CHARS] of a thought's text. */
export function thinkingWindow(text: string): string {
  return text.length > THINKING_WINDOW_CHARS ? text.slice(-THINKING_WINDOW_CHARS) : text;
}

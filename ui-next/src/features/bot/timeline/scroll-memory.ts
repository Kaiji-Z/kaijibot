// Where each conversation was left (spec §14.4). Leaving a conversation and coming back finds
// the same turn in view — unless the reader was at the latest message, in which case the latest
// is where it goes, whatever arrived since. In memory only, for as long as the page lives.

export type ScrollMark = { top: number; atBottom: boolean };

const marks = new Map<string, ScrollMark>();

export function markScroll(sessionKey: string, mark: ScrollMark): void {
  marks.set(sessionKey, mark);
}

export function recallScroll(sessionKey: string): ScrollMark | null {
  return marks.get(sessionKey) ?? null;
}

/** A page load starts from no conversation's position; the tests too. */
export function clearScrollMarks(): void {
  marks.clear();
}

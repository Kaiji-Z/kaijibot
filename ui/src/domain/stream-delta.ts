import type { ChatEventPayload } from "../gateway/frames.ts";
import { textOfContent } from "./timeline.ts";

// The words of a streamed reply on screen, as the frames of a connection that declared
// `chat-deltas` move them (src/gateway/server-chat.ts, 2026-12-27). Such a `chat` delta carries
// only the words not shown before and where they start in the reply (`delta: { from, text }`),
// not the whole reply again on every tick. A frame of an older gateway carries the whole text
// under `message`. The final, aborted and error frames carry the whole text either way.
//
// A frame ahead of what is shown is a gap — a frame was skipped (the gateway drops the frames
// of a slow socket) or the connection came back mid-reply — and nothing is written then: the
// gateway is asked (`chat.snapshot`) for the words so far, and the stream goes on from them.

/** What a `chat` delta frame carries of the words. */
export type ChatDeltaFrame = Pick<ChatEventPayload, "state" | "delta" | "message">;

/** How one delta frame leaves the words on screen. */
export type StreamDeltaResult = { text: string; gap: boolean };

export function applyChatDelta(current: string, frame: ChatDeltaFrame): StreamDeltaResult {
  const delta = frame.delta;
  if (!delta) {
    // An older gateway: the whole text. A frame with none leaves what is shown.
    const text = textOfContent(frame.message?.content);
    return { text: text || current, gap: false };
  }
  if (!delta.text) {
    return { text: current, gap: false };
  }
  if (delta.from > current.length) {
    return { text: current, gap: true };
  }
  // Written at its offset: right after what is shown, over a frame already accounted for, or
  // from the start when the reply's text was replaced.
  return { text: current.slice(0, delta.from) + delta.text, gap: false };
}

/**
 * Asks the gateway for the words of a stream whose frame was dropped. One ask per stream at a
 * time: the frames behind the hole are gaps too. A reset — the reply ended, the page changed
 * its session, the socket went — makes a late answer count for nothing.
 */
export function createStreamRepairer<K>(params: {
  ask: (key: K) => Promise<string | null>;
  onText: (key: K, text: string) => void;
  /**
   * What makes two keys the same stream when a key is an object. A fresh literal is a different
   * key to the set every time, and the one-ask rule would not hold: the room page, keyed by
   * `{ runId, sessionKey }`, asked once per frame behind a hole (review of 2026-12-27).
   */
  keyOf?: (key: K) => string;
}) {
  const asked = new Set<K | string>();
  const idOf = (key: K): K | string => (params.keyOf ? params.keyOf(key) : key);
  let generation = 0;
  return {
    async repair(key: K): Promise<void> {
      if (asked.has(idOf(key))) {
        return;
      }
      asked.add(idOf(key));
      const askedIn = generation;
      try {
        const text = await params.ask(key);
        if (text && askedIn === generation) {
          params.onText(key, text);
        }
      } catch {
        // Not connected, or a gateway without the method: the final frame carries the whole
        // reply, as it always did.
      } finally {
        if (askedIn === generation) {
          asked.delete(idOf(key));
        }
      }
    },
    reset(): void {
      generation += 1;
      asked.clear();
    },
  };
}

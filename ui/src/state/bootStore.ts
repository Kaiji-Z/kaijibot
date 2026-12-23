// Whether the gateway is still starting (gateway follow-up #1, 2026-12-23). The gateway answers
// requests before its startup sequence is over, and the first turn sent in that window waits;
// nothing told the user why. Its health snapshot now says so (`booting`): a client reads it from
// hello's snapshot (the cached health) and from the `health` events after it.

import type { GatewayFrame } from "../gateway/frames.ts";

export type BootState = {
  /** null until the gateway has said one way or the other. */
  booting: boolean | null;
};

export const EMPTY_BOOT_STATE: BootState = { booting: null };

function bootingOf(payload: unknown): boolean | null {
  if (payload === null || typeof payload !== "object") {
    return null;
  }
  const booting = (payload as { booting?: unknown }).booting;
  return typeof booting === "boolean" ? booting : null;
}

/** Folds a gateway frame into the boot state; a frame without a `booting` leaves it as it is. */
export function applyBootFrame(state: BootState, frame: GatewayFrame): BootState {
  if (frame.event !== "health") {
    return state;
  }
  const booting = bootingOf(frame.payload);
  return booting === null ? state : { booting };
}

/** What hello says: its snapshot carries the cached health once the gateway has one. */
export function bootingFromHelloSnapshot(snapshot: unknown): boolean | null {
  if (snapshot === null || typeof snapshot !== "object") {
    return null;
  }
  return bootingOf((snapshot as { health?: unknown }).health);
}

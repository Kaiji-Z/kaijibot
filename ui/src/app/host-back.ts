import { useEffect, useRef } from "react";

// What the host's back key does before it reaches the page's history. The Android launcher asks
// the page first — `window.kaijiBack()` — and what lies on top of the page closes: a sheet, a
// side page, a menu. Only when nothing is open does the launcher go back a page
// (`android/.../core/PageBack.kt`). The keyboard's Esc does the same job on a desktop; this is
// that order for the phone, where there is no key to press (2026-12-27: with a sheet open, the
// back key went up a page behind it, or left the page, with the sheet still covering it).

type Dismiss = () => void;

/** What is open on top of the page, innermost last. */
const openLayers: Dismiss[] = [];

/** Closes the innermost thing that is open; `false` when nothing is. */
export function hostBack(): boolean {
  const top = openLayers.at(-1);
  if (top === undefined) {
    return false;
  }
  top();
  return true;
}

/** Puts `hostBack` where the launcher finds it; the cleanup takes it away again. */
export function installHostBack(): () => void {
  window.kaijiBack = hostBack;
  return () => {
    if (window.kaijiBack === hostBack) {
      delete window.kaijiBack;
    }
  };
}

/**
 * While `active`, the host's back key closes this and nothing else. What opens last is the
 * innermost: a sheet opened from a side page closes first, the side page on the next press.
 */
export function useHostDismiss(active: boolean, dismiss: () => void): void {
  const latest = useRef(dismiss);
  useEffect(() => {
    latest.current = dismiss;
  }, [dismiss]);
  useEffect(() => {
    if (!active) {
      return;
    }
    const layer = () => {
      latest.current();
    };
    openLayers.push(layer);
    return () => {
      const index = openLayers.indexOf(layer);
      if (index >= 0) {
        openLayers.splice(index, 1);
      }
    };
  }, [active]);
}

declare global {
  interface Window {
    /** The launcher's back key asks the page first; `true` when the page closed something. */
    kaijiBack?: () => boolean;
  }
}

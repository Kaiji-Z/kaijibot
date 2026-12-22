import { useSyncExternalStore } from "react";
import { readLayout, subscribeLayout, type LayoutKind } from "./breakpoints.ts";

/** Which of the four layouts (spec §14.2) the window has now; follows resizes. */
export function useLayout(): LayoutKind {
  return useSyncExternalStore(
    (listener) => subscribeLayout(window, listener),
    () => readLayout(window),
    () => readLayout(window),
  );
}

import { TABLE_BOX_CLASS } from "../gateway/markdown.ts";

// Where a table's box is scrolled (2026-12-29). On a phone the scrollbar is hidden, so a table
// wider than the reply looked cut off, with nothing to say it scrolls: the box now carries
// `data-scroll` — `start` while more of the table lies to the right, `middle` on both sides,
// `end` at its end, `fit` when the whole table is in view — and design.css draws a shadow
// inside each edge that still has table beyond it. The table itself is the scroller (design.css).

export type TableScrollPosition = "start" | "middle" | "end" | "fit";

/** A pixel either way: a browser may report the end a fraction short of it. */
const AT_EDGE_PX = 1;

/** Where a scroller is, by the browser's own figures (jsdom leaves them at zero). */
export function tableScrollPositionOf(scroller: {
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
}): TableScrollPosition {
  const beyond = scroller.scrollWidth - scroller.clientWidth;
  if (beyond <= AT_EDGE_PX) {
    return "fit";
  }
  if (scroller.scrollLeft <= AT_EDGE_PX) {
    return "start";
  }
  return scroller.scrollLeft >= beyond - AT_EDGE_PX ? "end" : "middle";
}

/** Marks every table box under `root` now and as the reader scrolls or the box resizes. Returns the undo. */
export function markTableBoxes(root: HTMLElement): () => void {
  const boxes = Array.from(root.querySelectorAll<HTMLElement>(`.${TABLE_BOX_CLASS}`));
  const scrollers = boxes
    .map((box) => box.querySelector<HTMLElement>("table"))
    .filter((table): table is HTMLElement => table !== null);
  if (scrollers.length === 0) {
    return () => {};
  }
  const update = () => {
    for (const box of boxes) {
      const scroller = box.querySelector<HTMLElement>("table");
      if (scroller) {
        box.dataset.scroll = tableScrollPositionOf(scroller);
      }
    }
  };
  update();
  for (const scroller of scrollers) {
    scroller.addEventListener("scroll", update, { passive: true });
  }
  // A reply that is still streaming, a fold opened under it, a turn of the phone: the box is
  // measured again, and a table that now fits says so.
  const observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => update());
  for (const scroller of scrollers) {
    observer?.observe(scroller);
  }
  return () => {
    for (const scroller of scrollers) {
      scroller.removeEventListener("scroll", update);
    }
    observer?.disconnect();
  };
}

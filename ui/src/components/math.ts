import type { Katex } from "../gateway/katex.runtime.ts";

// What typesets a formula on the page (2026-12-27). The renderer leaves each formula as its TeX
// in a placeholder (gateway/markdown.ts, `.math-tex[data-tex]`); this asks KaTeX to draw it once
// the block is on the page. Until the library has loaded — and if it never does — the formula
// stays as its source, which is readable, and the page goes on.
//
// KaTeX is loaded by the first formula the page shows (gateway/katex.runtime.ts); after that it
// is at hand at once, so a streaming formula is drawn in the same frame it arrives.

/** The library once it has loaded; `null` until then. */
let atHand: Katex | null = null;

/** A block's formulas, typeset. Returns what to call when the block leaves the page or is
 *  written again: a formula drawn into a node that is gone would be drawn for nobody. */
export function typesetMathIn(root: HTMLElement): () => void {
  const formulas = [...root.querySelectorAll<HTMLElement>(".math-tex[data-tex]")];
  if (formulas.length === 0) {
    return () => {};
  }
  let live = true;
  const typeset = (library: Katex) => {
    for (const node of formulas) {
      if (!live || !node.isConnected || node.classList.contains("is-rendered")) {
        continue;
      }
      // A formula that is not one is drawn in red where it stands, not thrown: the reply's
      // other words are not lost over it. `strict: "ignore"`: a Chinese character inside
      // formula is common and would warn on every render otherwise. `trust` stays off — no
      // `\href`, no `\includegraphics` from a reply.
      library.render(node.dataset.tex ?? "", node, {
        displayMode: node.dataset.display === "1",
        throwOnError: false,
        strict: "ignore",
      });
      node.classList.add("is-rendered");
    }
  };
  if (atHand) {
    typeset(atHand);
    return () => {
      live = false;
    };
  }
  void import("../gateway/katex.runtime.ts")
    .then((runtime) => runtime.loadKatex())
    .then((library) => {
      atHand = library;
      typeset(library);
    })
    .catch(() => {
      // KaTeX did not come (the network, an old page): the formulas keep their source.
    });
  return () => {
    live = false;
  };
}

// The one place KaTeX is imported (2026-12-27), and only once a formula is on the page: the
// library is a quarter of a megabyte, and a reply without one should not wait for it. Its
// stylesheet travels with this module — Vite emits both as one chunk, the fonts included — so
// a page that never shows a formula never fetches any of it.
import "katex/dist/katex.min.css";

export type Katex = typeof import("katex").default;

let loading: Promise<Katex> | null = null;

/** The library, loaded once for the page. */
export function loadKatex(): Promise<Katex> {
  loading ??= import("katex").then((module) => module.default);
  return loading;
}

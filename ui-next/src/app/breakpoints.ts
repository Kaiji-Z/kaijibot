// The four layouts of spec §14.2, chosen by the window's width: below 600 one column with the
// bottom tab bar; 600–959 an icon rail beside one column (a list page or a detail page); 960–1279
// a tab + selector column beside the work column; from 1280 a third (details) column.
// The React binding is app/useLayout.ts.

export type LayoutKind = "phone" | "narrow" | "medium" | "wide";

export const LAYOUT_ORDER: readonly LayoutKind[] = ["phone", "narrow", "medium", "wide"];

export const LAYOUT_MEDIA_QUERIES: Readonly<Record<LayoutKind, string>> = {
  phone: "(max-width: 599px)",
  narrow: "(min-width: 600px) and (max-width: 959px)",
  medium: "(min-width: 960px) and (max-width: 1279px)",
  wide: "(min-width: 1280px)",
};

/** Where each layout's upper bound sits (the media queries say the same in words). */
const LAYOUT_MIN_WIDTH: Readonly<Record<LayoutKind, number>> = {
  phone: 0,
  narrow: 600,
  medium: 960,
  wide: 1280,
};

export function layoutForWidth(width: number): LayoutKind {
  let kind: LayoutKind = "phone";
  for (const candidate of LAYOUT_ORDER) {
    if (width >= LAYOUT_MIN_WIDTH[candidate]) {
      kind = candidate;
    }
  }
  return kind;
}

/** True when the layout has the tab + selector column (a list stays beside the work). */
export function hasSelectorColumn(layout: LayoutKind): boolean {
  return layout === "medium" || layout === "wide";
}

/** True when the layout shows the details column beside the work (not as a sheet). */
export function hasDetailsColumn(layout: LayoutKind): boolean {
  return layout === "wide";
}

export type LayoutHost = {
  matchMedia?: (query: string) => MediaQueryList;
  innerWidth: number;
};

function mediaListFor(host: LayoutHost, kind: LayoutKind): MediaQueryList | null {
  if (typeof host.matchMedia !== "function") {
    return null;
  }
  try {
    return host.matchMedia(LAYOUT_MEDIA_QUERIES[kind]);
  } catch {
    return null;
  }
}

export function readLayout(host: LayoutHost = window): LayoutKind {
  for (const kind of LAYOUT_ORDER) {
    if (mediaListFor(host, kind)?.matches) {
      return kind;
    }
  }
  return layoutForWidth(host.innerWidth);
}

export function subscribeLayout(host: LayoutHost, listener: () => void): () => void {
  const lists = LAYOUT_ORDER.map((kind) => mediaListFor(host, kind)).filter(
    (list): list is MediaQueryList => list !== null,
  );
  for (const list of lists) {
    list.addEventListener("change", listener);
  }
  return () => {
    for (const list of lists) {
      list.removeEventListener("change", listener);
    }
  };
}

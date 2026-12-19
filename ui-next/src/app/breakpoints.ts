// The three layouts of spec 5.2, chosen by the window's width: below 600 one column with the
// bottom tab bar, 600–1199 a list column beside the detail, from 1200 a third (info) column.
// The React binding is app/useLayout.ts.

export type LayoutKind = "phone" | "medium" | "wide";

export const LAYOUT_ORDER: readonly LayoutKind[] = ["phone", "medium", "wide"];

export const LAYOUT_MEDIA_QUERIES: Readonly<Record<LayoutKind, string>> = {
  phone: "(max-width: 599px)",
  medium: "(min-width: 600px) and (max-width: 1199px)",
  wide: "(min-width: 1200px)",
};

export function layoutForWidth(width: number): LayoutKind {
  if (width < 600) {
    return "phone";
  }
  if (width < 1200) {
    return "medium";
  }
  return "wide";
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

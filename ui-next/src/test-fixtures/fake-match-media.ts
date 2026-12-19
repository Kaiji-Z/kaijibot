import { LAYOUT_MEDIA_QUERIES, type LayoutKind } from "../app/breakpoints.ts";

// A fake `window.matchMedia` that answers the three layout queries of app/breakpoints.ts from one
// `set(layout)` switch, so that tests can move a component from the phone layout to the wide one.

export type InstalledFakeLayoutMedia = {
  /** Makes the query of this layout match and fires `change` on the queries whose answer moved. */
  set: (layout: LayoutKind) => void;
  listenerCount: () => number;
  restore: () => void;
};

type Callback = EventListenerOrEventListenerObject | null;

export function installFakeLayoutMedia(initial: LayoutKind = "phone"): InstalledFakeLayoutMedia {
  const previous = window.matchMedia;
  const queries = Object.values(LAYOUT_MEDIA_QUERIES);
  const lists = new Map<string, { listeners: Map<Callback, () => void>; matches: boolean }>(
    queries.map((query) => [query, { listeners: new Map(), matches: false }]),
  );
  let current: LayoutKind = initial;
  const listFor = (query: string) => {
    let list = lists.get(query);
    if (!list) {
      list = { listeners: new Map(), matches: false };
      lists.set(query, list);
    }
    return list;
  };
  const apply = (query: string) => {
    const list = listFor(query);
    list.matches = query === LAYOUT_MEDIA_QUERIES[current];
  };
  for (const query of queries) {
    apply(query);
  }
  window.matchMedia = (query: string): MediaQueryList => {
    const list = listFor(query);
    return {
      get matches() {
        return list.matches;
      },
      media: query,
      addEventListener: (_type: string, callback: Callback) => {
        if (callback && !list.listeners.has(callback)) {
          list.listeners.set(callback, () => (callback as EventListener)(new Event("change")));
        }
      },
      removeEventListener: (_type: string, callback: Callback) => {
        if (callback) {
          list.listeners.delete(callback);
        }
      },
    } as unknown as MediaQueryList;
  };
  return {
    set(layout) {
      current = layout;
      for (const query of queries) {
        const list = listFor(query);
        const matches = query === LAYOUT_MEDIA_QUERIES[current];
        if (list.matches === matches) {
          continue;
        }
        list.matches = matches;
        for (const listener of Array.from(list.listeners.values())) {
          listener();
        }
      }
    },
    listenerCount() {
      let count = 0;
      for (const list of lists.values()) {
        count += list.listeners.size;
      }
      return count;
    },
    restore() {
      if (previous) {
        window.matchMedia = previous;
      } else {
        delete (window as { matchMedia?: unknown }).matchMedia;
      }
    },
  };
}

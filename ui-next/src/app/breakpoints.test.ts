import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import {
  LAYOUT_MEDIA_QUERIES,
  layoutForWidth,
  readLayout,
  subscribeLayout,
  type LayoutHost,
} from "./breakpoints.ts";
import { useLayout } from "./useLayout.ts";

describe("layoutForWidth", () => {
  it("phone below 600, medium up to 1199, wide from 1200", () => {
    expect(layoutForWidth(320)).toBe("phone");
    expect(layoutForWidth(390)).toBe("phone");
    expect(layoutForWidth(599)).toBe("phone");
    expect(layoutForWidth(600)).toBe("medium");
    expect(layoutForWidth(1024)).toBe("medium");
    expect(layoutForWidth(1199)).toBe("medium");
    expect(layoutForWidth(1200)).toBe("wide");
    expect(layoutForWidth(1440)).toBe("wide");
  });
});

describe("readLayout", () => {
  it("takes the first of phone, medium, wide whose media query matches", () => {
    const asked: string[] = [];
    const host = (answer: string): LayoutHost => ({
      innerWidth: 1440,
      matchMedia: (query: string) => {
        asked.push(query);
        return { matches: query === answer, media: query } as MediaQueryList;
      },
    });
    expect(readLayout(host(LAYOUT_MEDIA_QUERIES.phone))).toBe("phone");
    expect(asked).toEqual([LAYOUT_MEDIA_QUERIES.phone]);
    asked.length = 0;
    expect(readLayout(host(LAYOUT_MEDIA_QUERIES.medium))).toBe("medium");
    expect(asked).toEqual([LAYOUT_MEDIA_QUERIES.phone, LAYOUT_MEDIA_QUERIES.medium]);
    asked.length = 0;
    expect(readLayout(host(LAYOUT_MEDIA_QUERIES.wide))).toBe("wide");
    expect(asked).toEqual([
      LAYOUT_MEDIA_QUERIES.phone,
      LAYOUT_MEDIA_QUERIES.medium,
      LAYOUT_MEDIA_QUERIES.wide,
    ]);
  });

  it("falls back to the window width when there is no matchMedia", () => {
    expect(readLayout({ innerWidth: 390 })).toBe("phone");
    expect(readLayout({ innerWidth: 800 })).toBe("medium");
    expect(readLayout({ innerWidth: 1440 })).toBe("wide");
  });
});

describe("subscribeLayout", () => {
  it("listens to every media query and stops on unsubscribe", () => {
    const listeners = new Map<string, Set<() => void>>();
    const host: LayoutHost = {
      innerWidth: 1440,
      matchMedia: (query: string) => {
        const own = new Set<() => void>();
        listeners.set(query, own);
        return {
          matches: false,
          media: query,
          addEventListener: (_type: string, listener: () => void) => {
            own.add(listener);
          },
          removeEventListener: (_type: string, listener: () => void) => {
            own.delete(listener);
          },
        } as unknown as MediaQueryList;
      },
    };
    let fired = 0;
    const unsubscribe = subscribeLayout(host, () => {
      fired += 1;
    });
    expect([...listeners.keys()]).toEqual([
      LAYOUT_MEDIA_QUERIES.phone,
      LAYOUT_MEDIA_QUERIES.medium,
      LAYOUT_MEDIA_QUERIES.wide,
    ]);
    for (const own of listeners.values()) {
      for (const listener of Array.from(own)) {
        listener();
      }
    }
    expect(fired).toBe(3);
    unsubscribe();
    for (const own of listeners.values()) {
      expect(own.size).toBe(0);
    }
  });

  it("does nothing when there is no matchMedia", () => {
    const unsubscribe = subscribeLayout({ innerWidth: 800 }, () => {
      throw new Error("must not fire");
    });
    expect(() => unsubscribe()).not.toThrow();
  });
});

describe("useLayout", () => {
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it("follows the media queries", () => {
    const media = installFakeLayoutMedia();
    media.set("phone");
    const rendered = renderHook(() => useLayout());
    expect(rendered.result.current).toBe("phone");
    act(() => {
      media.set("wide");
    });
    expect(rendered.result.current).toBe("wide");
    rendered.unmount();
    expect(media.listenerCount()).toBe(0);
  });
});

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { installFakeLayoutMedia } from "../test-fixtures/fake-match-media.ts";
import {
  LAYOUT_MEDIA_QUERIES,
  hasDetailsColumn,
  hasSelectorColumn,
  layoutForWidth,
  readLayout,
  subscribeLayout,
  type LayoutHost,
} from "./breakpoints.ts";
import { useLayout } from "./useLayout.ts";

// The four layouts of spec §14.2. The bounds moved from three tiers (600 / 1200) to four
// (600 / 960 / 1280) on the operator's 2026-12-21 redesign brief; the numbers below are the new
// contract, and the change is recorded in the evidence (R36).

describe("layoutForWidth", () => {
  it("phone below 600, narrow to 959, medium to 1279, wide from 1280", () => {
    expect(layoutForWidth(320)).toBe("phone");
    expect(layoutForWidth(390)).toBe("phone");
    expect(layoutForWidth(599)).toBe("phone");
    expect(layoutForWidth(600)).toBe("narrow");
    expect(layoutForWidth(800)).toBe("narrow");
    expect(layoutForWidth(959)).toBe("narrow");
    expect(layoutForWidth(960)).toBe("medium");
    expect(layoutForWidth(1024)).toBe("medium");
    expect(layoutForWidth(1199)).toBe("medium");
    expect(layoutForWidth(1200)).toBe("medium");
    expect(layoutForWidth(1279)).toBe("medium");
    expect(layoutForWidth(1280)).toBe("wide");
    expect(layoutForWidth(1440)).toBe("wide");
  });
});

describe("readLayout", () => {
  it("takes the first of phone, narrow, medium, wide whose media query matches", () => {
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
    expect(readLayout(host(LAYOUT_MEDIA_QUERIES.narrow))).toBe("narrow");
    expect(asked).toEqual([LAYOUT_MEDIA_QUERIES.phone, LAYOUT_MEDIA_QUERIES.narrow]);
    asked.length = 0;
    expect(readLayout(host(LAYOUT_MEDIA_QUERIES.medium))).toBe("medium");
    expect(asked).toEqual([
      LAYOUT_MEDIA_QUERIES.phone,
      LAYOUT_MEDIA_QUERIES.narrow,
      LAYOUT_MEDIA_QUERIES.medium,
    ]);
    asked.length = 0;
    expect(readLayout(host(LAYOUT_MEDIA_QUERIES.wide))).toBe("wide");
    expect(asked).toEqual([
      LAYOUT_MEDIA_QUERIES.phone,
      LAYOUT_MEDIA_QUERIES.narrow,
      LAYOUT_MEDIA_QUERIES.medium,
      LAYOUT_MEDIA_QUERIES.wide,
    ]);
  });

  it("falls back to the window width when there is no matchMedia", () => {
    expect(readLayout({ innerWidth: 390 })).toBe("phone");
    expect(readLayout({ innerWidth: 800 })).toBe("narrow");
    expect(readLayout({ innerWidth: 1024 })).toBe("medium");
    expect(readLayout({ innerWidth: 1440 })).toBe("wide");
  });
});

describe("which columns a layout has", () => {
  it("the selector column from 960, the details column from 1280", () => {
    expect(hasSelectorColumn("phone")).toBe(false);
    expect(hasSelectorColumn("narrow")).toBe(false);
    expect(hasSelectorColumn("medium")).toBe(true);
    expect(hasSelectorColumn("wide")).toBe(true);
    expect(hasDetailsColumn("phone")).toBe(false);
    expect(hasDetailsColumn("narrow")).toBe(false);
    expect(hasDetailsColumn("medium")).toBe(false);
    expect(hasDetailsColumn("wide")).toBe(true);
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
      LAYOUT_MEDIA_QUERIES.narrow,
      LAYOUT_MEDIA_QUERIES.medium,
      LAYOUT_MEDIA_QUERIES.wide,
    ]);
    for (const own of listeners.values()) {
      for (const listener of Array.from(own)) {
        listener();
      }
    }
    expect(fired).toBe(4);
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

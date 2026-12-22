// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeStorage, type InstalledStorage } from "../../test-fixtures/fake-storage.ts";
import { i18n, resolveNavigatorLocale, t, useI18n } from "../index.ts";
import { en } from "../locales/en.ts";
import { zh_CN } from "../locales/zh-CN.ts";

// The consistency check of spec 9.8, done the way ui/src/i18n/test/translate.test.ts does it:
// every locale, flattened, has exactly the keys of `en`. English and Chinese are the only two
// languages (operator decision 2026-12-22).

type Nested = { [key: string]: string | Nested };

function flatten(value: Nested, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, nested]) => {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof nested === "string") {
      return [fullKey];
    }
    return flatten(nested, fullKey);
  });
}

const OTHER_LOCALES: Record<string, Nested> = {
  zh_CN,
};

let local: InstalledStorage;

beforeEach(async () => {
  local = installFakeStorage("localStorage");
  await i18n.setLocale("en");
});

afterEach(() => {
  local.restore();
});

describe("i18n", () => {
  it("returns the key when a translation is missing", () => {
    expect(t("non.existent.key")).toBe("non.existent.key");
  });

  it("translates and fills in parameters", () => {
    // The first tab is 对话 / Chats since the 2026-12-21 redesign (spec §14.3); it used to be
    // 首页 / Home.
    expect(t("nav.home")).toBe("Chats");
    expect(t("connection.retryIn", { seconds: "4" })).toBe("4s");
    expect(t("connection.retryIn", {})).toBe("{seconds}s");
  });

  it("uses the Chinese words for zh-CN and falls back to English for a missing key", async () => {
    await i18n.setLocale("zh-CN");
    expect(t("nav.inbox")).toBe("需要你");
    expect(t("connection.lost")).toBe("连接中断");
    expect(t("connection.restarting")).toBe("网关正在重启");
    expect(t("non.existent.key")).toBe("non.existent.key");
  });

  it("the document says which language it is in", async () => {
    // A screen reader picks its voice from `lang`; it used to stay `en` from index.html whatever
    // the locale (accessibility scan 2026-12-23).
    expect(document.documentElement.lang).toBe("en");
    await i18n.setLocale("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    await i18n.setLocale("en");
    expect(document.documentElement.lang).toBe("en");
  });

  it("keeps Chinese out of the English words", () => {
    // Four reviews on 2026-12-23 each found a Chinese menu name or a mode word left inside an
    // English sentence (系统 › 机器人, 立即). The language's own name is the one exception.
    const cjk = /[\u4e00-\u9fff]/;
    const offenders: string[] = [];
    const walk = (value: Nested, prefix = ""): void => {
      for (const [key, nested] of Object.entries(value)) {
        const fullKey = prefix ? `${prefix}.${key}` : key;
        if (typeof nested === "string") {
          if (fullKey !== "languages.zhCN" && cjk.test(nested)) {
            offenders.push(fullKey);
          }
        } else {
          walk(nested, fullKey);
        }
      }
    };
    walk(en);
    expect(offenders).toEqual([]);
  });

  it("keeps every locale on exactly the keys of English", () => {
    const englishKeys = flatten(en);
    expect(englishKeys.length).toBeGreaterThan(20);
    for (const [locale, value] of Object.entries(OTHER_LOCALES)) {
      expect(flatten(value), locale).toEqual(englishKeys);
    }
  });

  it("names every supported language in every locale", () => {
    const languageKeys = Object.keys(en.languages as Nested).toSorted();
    expect(languageKeys).toEqual(["en", "zhCN"]);
    for (const [locale, value] of Object.entries(OTHER_LOCALES)) {
      expect(Object.keys(value.languages as Nested).toSorted(), locale).toEqual(languageKeys);
    }
  });

  it("remembers the locale under the old key", async () => {
    await i18n.setLocale("zh-CN");
    expect(local.storage.getItem("kaijibot.i18n.locale")).toBe("zh-CN");
  });

  it("resolves the browser language like the old UI", () => {
    expect(resolveNavigatorLocale("zh-CN")).toBe("zh-CN");
    // No Traditional Chinese locale: every Chinese browser language gets the Chinese words.
    expect(resolveNavigatorLocale("zh-HK")).toBe("zh-CN");
    expect(resolveNavigatorLocale("zh-TW")).toBe("zh-CN");
    expect(resolveNavigatorLocale("en-US")).toBe("en");
    expect(resolveNavigatorLocale("pt-BR")).toBe("en");
    expect(resolveNavigatorLocale("")).toBe("en");
  });

  it("useI18n() re-renders when the locale changes", async () => {
    const rendered = renderHook(() => useI18n());
    expect(rendered.result.current.locale).toBe("en");
    expect(rendered.result.current.t("nav.settings")).toBe("Settings");
    await act(async () => {
      await rendered.result.current.setLocale("zh-CN");
    });
    expect(rendered.result.current.locale).toBe("zh-CN");
    expect(rendered.result.current.t("nav.settings")).toBe("设置");
  });

  it("loads a saved non-English locale on startup", async () => {
    vi.resetModules();
    local.storage.setItem("kaijibot.i18n.locale", "zh-CN");
    const fresh = await import("../lib/translate.ts");
    await vi.waitFor(() => expect(fresh.i18n.getLocale()).toBe("zh-CN"));
    expect(fresh.t("nav.activity")).toBe("动态");
  });

  it("a saved language that is no longer offered falls back to the browser's", async () => {
    // Someone who picked one of the retired locales keeps its code in storage.
    vi.resetModules();
    local.storage.setItem("kaijibot.i18n.locale", "de");
    const fresh = await import("../lib/translate.ts");
    await vi.waitFor(() => expect(fresh.i18n.getLocale()).toBe("en"));
    expect(fresh.t("nav.activity")).toBe("Activity");
  });
});

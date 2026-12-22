import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  loadLazyLocaleTranslation,
  resolveNavigatorLocale,
} from "../../ui/src/i18n/lib/registry.ts";
import type { TranslationMap } from "../../ui/src/i18n/lib/types.ts";

function getNestedTranslation(map: TranslationMap | null, ...path: string[]): string | undefined {
  let value: string | TranslationMap | undefined = map ?? undefined;
  for (const key of path) {
    if (value === undefined || typeof value === "string") {
      return undefined;
    }
    value = value[key];
  }
  return typeof value === "string" ? value : undefined;
}

describe("ui i18n locale registry", () => {
  it("lists supported locales (English and Chinese only)", () => {
    expect(SUPPORTED_LOCALES).toEqual(["en", "zh-CN"]);
    expect(DEFAULT_LOCALE).toBe("en");
  });

  it("resolves browser locale fallbacks", () => {
    expect(resolveNavigatorLocale("zh-CN")).toBe("zh-CN");
    expect(resolveNavigatorLocale("zh")).toBe("zh-CN");
    // No Traditional Chinese locale: every Chinese browser language gets the Chinese words.
    expect(resolveNavigatorLocale("zh-HK")).toBe("zh-CN");
    expect(resolveNavigatorLocale("zh-TW")).toBe("zh-CN");
    expect(resolveNavigatorLocale("zh-Hant")).toBe("zh-CN");
    expect(resolveNavigatorLocale("en-US")).toBe("en");
    expect(resolveNavigatorLocale("de-DE")).toBe("en");
    expect(resolveNavigatorLocale("ja-JP")).toBe("en");
    expect(resolveNavigatorLocale("")).toBe("en");
  });

  it("loads lazy locale translations from the registry", async () => {
    const zhCN = await loadLazyLocaleTranslation("zh-CN");

    expect(getNestedTranslation(zhCN, "nav", "home")).toBe("对话");
    expect(getNestedTranslation(zhCN, "nav", "inbox")).toBe("需要你");
    expect(getNestedTranslation(zhCN, "languages", "zhCN")).toBe("简体中文");
    expect(await loadLazyLocaleTranslation("en")).toBeNull();
  });
});

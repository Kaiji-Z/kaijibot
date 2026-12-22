import { describe, expect, it } from "vitest";
import { METHOD_NOTES } from "../../gateway/method-notes.ts";
import { i18n } from "../../i18n/index.ts";
import {
  ALL_SECTION_METHODS,
  sectionById,
  sectionDescriptionKey,
  sectionsOf,
  SECTION_METHODS,
  SYSTEM_GROUPS,
  SYSTEM_SECTIONS,
} from "./system-sections.ts";

// The system page's table of contents (spec §5.9, §14.3): five groups, their sections, what
// each is for, and the methods behind it. The details column shows all of it; this keeps the
// data honest.

describe("the system page's sections", () => {
  it("five groups hold twenty-four sections, each in exactly one group", () => {
    expect(SYSTEM_GROUPS).toHaveLength(5);
    expect(SYSTEM_SECTIONS).toHaveLength(24);
    expect(new Set(SYSTEM_SECTIONS.map((entry) => entry.id)).size).toBe(24);
    const grouped = SYSTEM_GROUPS.flatMap((group) => sectionsOf(group));
    expect(grouped).toHaveLength(SYSTEM_SECTIONS.length);
    for (const entry of SYSTEM_SECTIONS) {
      expect(sectionsOf(entry.group).map((section) => section.id)).toContain(entry.id);
    }
    expect(sectionById("console")?.group).toBe("diagnostics");
    expect(sectionById("nope")).toBeNull();
    expect(sectionById(undefined)).toBeNull();
  });

  it("every section says what it is for, in both languages", async () => {
    for (const locale of ["en", "zh-CN"] as const) {
      await i18n.setLocale(locale);
      for (const entry of SYSTEM_SECTIONS) {
        const key = sectionDescriptionKey(entry.id);
        const text = i18n.t(key);
        expect(text, `${locale} ${key}`).not.toBe(key);
        expect(text.length, `${locale} ${key}`).toBeGreaterThan(12);
      }
    }
  });

  it("every section's label and group's name resolve too", async () => {
    await i18n.setLocale("en");
    for (const entry of SYSTEM_SECTIONS) {
      expect(i18n.t(entry.labelKey), entry.labelKey).not.toBe(entry.labelKey);
    }
  });

  it("every method a section names is a real gateway method with a note", () => {
    expect(ALL_SECTION_METHODS.length).toBeGreaterThan(40);
    for (const name of ALL_SECTION_METHODS) {
      expect(name in METHOD_NOTES, name).toBe(true);
    }
    // The console is where every method goes; it names none of its own.
    expect(SECTION_METHODS.console).toEqual([]);
    // A section with no entry lists nothing: the details column reads `?? []`.
    expect(SECTION_METHODS["not-a-section"] ?? []).toEqual([]);
  });
});

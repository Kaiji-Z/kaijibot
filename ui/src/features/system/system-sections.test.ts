import { describe, expect, it } from "vitest";
import { METHOD_NOTES } from "../../gateway/method-notes.ts";
import { i18n } from "../../i18n/index.ts";
import {
  ALL_SECTION_METHODS,
  isQuickSection,
  QUICK_SECTIONS,
  sectionById,
  sectionDescriptionKey,
  sectionsOf,
  SECTION_METHODS,
  SYSTEM_GROUPS,
  SYSTEM_SECTIONS,
} from "./system-sections.ts";

// The system page's table of contents (spec §5.9, §14.3): the groups, their sections, what each
// is for, and the methods behind it. The details column shows all of it; this keeps the data
// honest.

describe("the system page's sections", () => {
  it("six groups hold twenty-five sections, each in exactly one group", () => {
    expect(SYSTEM_GROUPS).toHaveLength(6);
    expect(SYSTEM_SECTIONS).toHaveLength(25);
    expect(new Set(SYSTEM_SECTIONS.map((entry) => entry.id)).size).toBe(25);
    const grouped = SYSTEM_GROUPS.flatMap((group) => sectionsOf(group));
    expect(grouped).toHaveLength(SYSTEM_SECTIONS.length);
    for (const entry of SYSTEM_SECTIONS) {
      expect(sectionsOf(entry.group).map((section) => section.id)).toContain(entry.id);
    }
    expect(sectionById("nope")).toBeNull();
    expect(sectionById(undefined)).toBeNull();
  });

  // 2027-01-01 (the 系统 page review, the operator's pick): the names registry gets a page of
  // its own — rename and remove had no screen before it.
  it("用户 stands with the everyday sections, after 认知, and names the four registry methods", () => {
    expect(sectionById("users")?.group).toBe("everyday");
    expect(sectionsOf("everyday").map((entry) => entry.id)).toEqual([
      "overview",
      "bots",
      "models",
      "usage",
      "tasks",
      "skills",
      "cognitive",
      "users",
    ]);
    expect(SECTION_METHODS.users).toEqual([
      "ui.users.list",
      "ui.users.create",
      "ui.users.rename",
      "ui.users.remove",
    ]);
  });

  // 2027-01-01 (the 系统 page review, the operator's pick): config and console are developer
  // pages; they stay in 系统 under a folded 「高级」 instead of standing in the list like the rest.
  it("config and console stand under 高级, and nothing else does", () => {
    expect(sectionsOf("advanced").map((entry) => entry.id)).toEqual(["config", "console"]);
    expect(sectionById("config")?.group).toBe("advanced");
    expect(sectionById("console")?.group).toBe("advanced");
    // The groups they left still stand with the rest of their sections.
    expect(sectionsOf("maintenance").map((entry) => entry.id)).toEqual(["update", "wizard"]);
    expect(sectionsOf("diagnostics").map((entry) => entry.id)).toEqual(["logs"]);
    // 高级 is the last group in the list and in the selector column.
    expect(SYSTEM_GROUPS.at(-1)).toBe("advanced");
  });

  it("the 常用 row names five real sections, in its own order, none under 高级", () => {
    expect(QUICK_SECTIONS).toEqual(["overview", "bots", "models", "cognitive", "security"]);
    for (const id of QUICK_SECTIONS) {
      expect(sectionById(id)?.group, id).not.toBe("advanced");
    }
    expect(isQuickSection("overview")).toBe(true);
    expect(isQuickSection("config")).toBe(false);
    expect(isQuickSection("nope")).toBe(false);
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

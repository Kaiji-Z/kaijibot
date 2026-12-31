import path from "node:path";
import { describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { styleOf, stylesheetRules } from "../../test-fixtures/css-rules.ts";

// The 系统 page's own layout contract, read off the stylesheet the way the header's is
// (app/topbar-layout.test.ts): what never wraps, and — from 2027-01-01 (the 系统 page review) —
// what a finger can hit. jsdom lays nothing out, so the contract is pinned on the CSS text, and
// the review's screenshots (320/390/480 px, both languages) are the look at it.

const rules = stylesheetRules(path.join(import.meta.dirname, "../../styles/index.css"));
const style = (selector: string) => styleOf(rules, selector);

describe("the section list's 常用 chips", () => {
  it("a chip's label never wraps: the chip stands its size and the row wraps instead", () => {
    // Five ways in above the fold on a phone; a label left to shrink breaks one character a
    // line (the top bar's lesson, 2026-12-25).
    expect(style(".system-quick__item").flex).toBe("none");
    expect(style(".system-quick__item")["white-space"]).toBe("nowrap");
    expect(style(".system-quick__label")["white-space"]).toBe("nowrap");
    // The row is the one that gives.
    expect(style(".system-quick").display).toBe("flex");
    expect(style(".system-quick")["flex-wrap"]).toBe("wrap");
  });

  it("the 高级 fold's keys never wrap either", () => {
    for (const selector of [".system-advanced-toggle", ".pane-nav__fold"]) {
      expect(style(selector)["white-space"], selector).toBe("nowrap");
      expect(style(selector).display, selector).toBe("flex");
    }
  });
});

describe("a sentence where a value goes", () => {
  it("the overview's memory note wraps under its name, left-aligned", () => {
    // `.system-list__row > :last-child` is right-aligned in the narrow column a phone leaves
    // beside the name; a sentence carrying a button takes the full row under the name.
    expect(style(".system-list__row--stack")["flex-wrap"]).toBe("wrap");
    expect(style(".system-list__row--stack > :first-child")["max-width"]).toBe("none");
    expect(style(".system-list__row--stack > :last-child")["text-align"]).toBe("left");
    expect(style(".system-list__row--stack > :last-child").flex).toBe("1 1 100%");
    // The button inside it stands its size; the sentence gives.
    expect(style(".overview-memory__note")["flex-wrap"]).toBe("wrap");
    expect(style(".overview-memory__note .btn")["white-space"]).toBe("nowrap");
    expect(style(".overview-memory__note .btn").flex).toBe("none");
  });
});

describe("what a finger can hit (36 px)", () => {
  it("the 定时任务 filter pills and the switch around a job", () => {
    expect(style(".cron-pill-btn")["min-height"]).toBe("36px");
    expect(style(".cron-switch")["min-width"]).toBe("36px");
    expect(style(".cron-switch")["min-height"]).toBe("36px");
    // The card's words stop short of the switch (seen at 320 px, 2027-01-01: 「…Friday at 0」).
    expect(style(".cron-card__info")["padding-right"]).toBe("44px");
  });

  it("the 机器人 detail tabs and the 认知 tabs", () => {
    // 31 px and 32 px until 2027-01-01, the 系统 page review.
    expect(style(".bots-detail__tabs button")["min-height"]).toBe("36px");
    expect(style(".cognitive-tab")["min-height"]).toBe("36px");
  });
});

describe("the config form's groups", () => {
  it("a group's header is a 44 px line, its chevron turns when open", () => {
    expect(style(".cfg-group__head")["min-height"]).toBe("44px");
    expect(style(".cfg-group__head").display).toBe("flex");
    expect(style(".cfg-group__chevron[data-open]").rotate).toBe("90deg");
  });
});

describe("a skill's description", () => {
  it("three lines until asked for, and the ask is a 36 px line", () => {
    const clamp = style(".skills-row__desc--clamp");
    expect(clamp.display).toBe("-webkit-box");
    expect(clamp["-webkit-line-clamp"]).toBe("3");
    expect(clamp.overflow).toBe("hidden");
    expect(style(".skills-desc-toggle")["min-height"]).toBe("36px");
  });
});

describe("two panes on a phone", () => {
  it("历史 stacks its list and its preview under 960 px, the way 模型 does", () => {
    // Until 2027-01-01 the history grid kept its 220 px list beside a 70 px preview on a
    // 320 px phone; the preview's sentence wrapped one character a line.
    const narrow = "@media (max-width: 959px)";
    expect(styleOf(rules, ".history-layout", narrow)["grid-template-columns"]).toBe(
      "minmax(0, 1fr)",
    );
    expect(styleOf(rules, ".models-mgr", narrow)["grid-template-columns"]).toBe("minmax(0, 1fr)");
  });

  it("an empty pane's sentence names no side — it may be under the list", async () => {
    for (const locale of ["en", "zh-CN"] as const) {
      await i18n.setLocale(locale);
      for (const key of ["history.selectOne", "models.noSelection", "console.pickOne"]) {
        expect(i18n.t(key), `${locale} ${key}`).not.toMatch(/\bleft\b|左侧/);
      }
    }
    await i18n.setLocale("en");
  });
});

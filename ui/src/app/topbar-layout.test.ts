import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The page header's words on a narrow screen. A label there is one line, whatever the width:
// CJK text may break between any two characters, so a word that is allowed to shrink collapses
// to one character per line — 「已连接」 on three lines beside its version on two, on every
// phone width up to 390 px (seen live 2026-12-25, and again in the narrow-screen audit on the
// English 「Connected」). jsdom lays nothing out, so the contract is pinned on the stylesheet
// text (the way method-coverage.test.ts reads a source file): what never wraps, what gives way
// and in which order, and that each threshold covers the widest the bar's parts really need.

type CssRule = { context: string; selector: string; body: string };

/** Every rule of a stylesheet, each with the at-rule it sits in (`""` at the top level). */
function parseRules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@import[^;]*;/g, "");
  const rules: CssRule[] = [];
  const walk = (context: string, start: number, end: number): number => {
    let index = start;
    for (;;) {
      const open = text.indexOf("{", index);
      // Past the parent's closing brace, so the caller does not read it as part of a selector.
      if (open < 0 || open >= end) {
        return end + 1;
      }
      const prelude = text.slice(index, open).trim().replace(/\s+/g, " ");
      let depth = 1;
      let cursor = open + 1;
      while (cursor < end && depth > 0) {
        const char = text[cursor];
        if (char === "{") {
          depth += 1;
        } else if (char === "}") {
          depth -= 1;
        }
        cursor += 1;
      }
      const body = text.slice(open + 1, cursor - 1);
      if (/^@(media|container|supports|layer)\b/.test(prelude)) {
        index = walk(prelude, open + 1, cursor - 1);
      } else {
        rules.push({ context, selector: prelude, body });
        index = cursor;
      }
    }
  };
  walk("", 0, text.length);
  return rules;
}

function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of body.split(";")) {
    const colon = entry.indexOf(":");
    if (colon > 0) {
      out[entry.slice(0, colon).trim()] = entry
        .slice(colon + 1)
        .trim()
        .replace(/\s+/g, " ");
    }
  }
  return out;
}

const selectorsOf = (rule: CssRule): string[] =>
  rule.selector.split(",").map((selector) => selector.trim());

const css = readFileSync(path.join(import.meta.dirname, "../styles/index.css"), "utf8");
const rules = parseRules(css);

/**
 * What applies to `selector` in an at-rule (`""` at the top level): the declarations of every
 * rule that names it — its own, and those of the groups it is part of — later ones winning.
 */
function style(selector: string, context = ""): Record<string, string> {
  const found = rules.filter(
    (rule) => rule.context === context && selectorsOf(rule).includes(selector),
  );
  expect(found.length, `${context ? `${context} ` : ""}{ ${selector} }`).toBeGreaterThan(0);
  return Object.assign({}, ...found.map((rule) => declarations(rule.body)));
}

/** The selectors a `@container topbar (…)` rule hides outright. */
function hiddenUnder(query: string): string[] {
  const context = `@container topbar (${query})`;
  return rules
    .filter((rule) => rule.context === context && declarations(rule.body).display === "none")
    .flatMap(selectorsOf)
    .toSorted();
}

/** The bar's own width (padding aside, as the container query measures it) below which … hides. */
const THRESHOLDS = {
  version: "width < 397px",
  countdown: "width < 475px",
  brandAndBackWord: "width < 454px",
  brand: "width < 295px",
} as const;

/**
 * What the bar's parts take at their natural size, in px, measured in Chromium on 2026-12-25.
 * The fixed parts, and the word at the largest text size (18 px; the smaller sizes need less):
 * in English, the longer of the two languages in every state, and — where it is the one that
 * matters on a phone — in Chinese.
 */
const NEED = {
  /** The brand, the details' switch, the settings button and the gaps between and around. */
  brandRow: 84 + 12 + 36 + 12 + 36 + 12,
  /** What stands to the word's right when the brand is gone: the gap, the two buttons. */
  afterWord: 12 + 36 + 12 + 36,
  /** The back button with its word, and the gap after it. */
  backWithWord: 83.6 + 12,
  /** The back button as the arrow alone, and the gap after it. */
  backArrowOnly: 36 + 12,
  word: {
    en: {
      connectedWithVersion: 197,
      connecting: 94.6,
      lostWithCountdown: 217,
      lost: 186.6,
      restartingWithCountdown: 275.2,
      restarting: 253.7,
    },
    zh: { lost: 129.3, restarting: 161.4 },
  },
} as const;

const widthOf = (query: string): number => Number(/(\d+(?:\.\d+)?)px/.exec(query)?.[1]);

/**
 * Inside the Android launcher one button more stands at the right of the bar — the launcher's
 * own front screen (`.app-topbar__home`, 36 px, shown only there): every bar is 48 px tighter,
 * the button and its gap, and each threshold moves by as much. The selectors carry
 * `[data-launcher]`, so a browser's bar gives way where it always did.
 */
const LAUNCHER_THRESHOLDS = {
  version: "width < 445px",
  countdown: "width < 523px",
  brandAndBackWord: "width < 502px",
  brand: "width < 343px",
} as const;
const HOME_BUTTON = 36 + 12;

describe("the page header's words stay on one line", () => {
  it("the header is a size container, so what it shows follows its own width", () => {
    const bar = style(".app-topbar");
    expect(bar["container-name"]).toBe("topbar");
    expect(bar["container-type"]).toBe("inline-size");
  });

  it("the bot page's state pill keeps its word on one line", () => {
    // 「空闲」 stood on two lines beside a long session title at 320 px (2026-12-29): the pill
    // was left to shrink, and a CJK word allowed to shrink breaks one character a line. It is
    // a status word like the bar's own — one line, never squeezed; the title beside it gives.
    const pill = style(".page-bot__status");
    expect(pill["white-space"]).toBe("nowrap");
    expect(pill.flex).toBe("none");
  });

  it("no word in the header breaks across lines", () => {
    for (const selector of [
      ".connection-status__label",
      ".connection-status__detail",
      ".badge-retry",
      ".app-topbar__back",
      ".app-topbar__title",
      ".nav-item__label",
      // The user control's name — on every bar since 2026-12-31, one name or more.
      ".app-topbar__user-name",
    ]) {
      expect(style(selector)["white-space"], selector).toBe("nowrap");
    }
  });

  it("the word keeps its whole self on a line and, past that, ends in an ellipsis", () => {
    const word = style(".connection-status__label");
    expect(word["min-width"]).toBe("0");
    expect(word.overflow).toBe("hidden");
    expect(word["text-overflow"]).toBe("ellipsis");
    // The status is the one part of the bar that may shrink — so that its word can be cut when
    // nothing else is left to give. A detail is never cut halfway: it goes whole (below) or
    // stands whole, as wide as a version can be long.
    expect(style(".connection-status")["min-width"]).toBe("0");
    const detail = style(".connection-status__detail");
    expect(detail.flex).toBe("none");
    expect(detail["max-width"]).toBe("9rem");
    expect(detail["text-overflow"]).toBe("ellipsis");
  });

  it("the buttons and the brand keep their size: a 36 px button was squeezed to 20 px", () => {
    for (const selector of [
      ".app-topbar__rail",
      ".app-topbar__settings",
      ".app-topbar__home",
      ".app-topbar__brand",
      ".badge-retry",
      // The user control, on every bar since 2026-12-31: it and its button never shrink.
      ".app-topbar__user",
      ".app-topbar__user-button",
    ]) {
      expect(style(selector).flex, selector).toBe("none");
    }
  });

  it("inside the launcher one button more stands at the right: the same order, every threshold moved by its width", () => {
    // The launcher's front screen is one press away on every page (the operator's navigation
    // rule, 2026-12-27), so the bar there has three buttons where a browser has two.
    expect(hiddenUnder(LAUNCHER_THRESHOLDS.version)).toEqual([
      ".app-topbar[data-launcher] .connection-status__version",
    ]);
    expect(hiddenUnder(LAUNCHER_THRESHOLDS.countdown)).toEqual([
      ".app-topbar[data-launcher] .connection-status__countdown",
    ]);
    const longWord = ["lost", "authFailed", "restarting"].flatMap((word) => [
      `.app-topbar[data-launcher][data-connection-word="${word}"] .app-topbar__back-word`,
      `.app-topbar[data-launcher][data-connection-word="${word}"] .app-topbar__brand`,
    ]);
    expect(hiddenUnder(LAUNCHER_THRESHOLDS.brandAndBackWord)).toEqual(longWord.toSorted());
    expect(hiddenUnder(LAUNCHER_THRESHOLDS.brand)).toEqual([
      ".app-topbar[data-launcher] .app-topbar__brand",
    ]);
    // A launcher threshold is never earlier than what the bar needs without the button — and
    // never later than the button's width past it: the launcher's rules cover the browser's.
    for (const key of ["version", "countdown", "brandAndBackWord", "brand"] as const) {
      expect(widthOf(LAUNCHER_THRESHOLDS[key]), key).toBe(widthOf(THRESHOLDS[key]) + HOME_BUTTON);
    }
  });

  it("gives way in order: the version, the countdown, then — for a long word — the brand and the back button's word", () => {
    expect(hiddenUnder(THRESHOLDS.version)).toEqual([".connection-status__version"]);
    expect(hiddenUnder(THRESHOLDS.countdown)).toEqual([".connection-status__countdown"]);
    const longWord = ["lost", "authFailed", "restarting"].flatMap((word) => [
      `.app-topbar[data-connection-word="${word}"] .app-topbar__back-word`,
      `.app-topbar[data-connection-word="${word}"] .app-topbar__brand`,
    ]);
    expect(hiddenUnder(THRESHOLDS.brandAndBackWord)).toEqual(longWord.toSorted());
    expect(hiddenUnder(THRESHOLDS.brand)).toEqual([".app-topbar__brand"]);
    // The order itself, in each state, as the bar narrows: for a long word the countdown goes
    // before the brand (and the back button's word) does; for a short one the version does.
    expect(widthOf(THRESHOLDS.countdown)).toBeGreaterThan(widthOf(THRESHOLDS.brandAndBackWord));
    expect(widthOf(THRESHOLDS.version)).toBeGreaterThan(widthOf(THRESHOLDS.brand));
  });

  it("each threshold covers the widest the kept parts really need", () => {
    const { brandRow, afterWord, backWithWord, backArrowOnly } = NEED;
    const en = NEED.word.en;
    // The version stays only when it fits beside the brand — and beside the back button's word.
    expect(widthOf(THRESHOLDS.version)).toBeGreaterThanOrEqual(brandRow + en.connectedWithVersion);
    expect(widthOf(THRESHOLDS.version)).toBeGreaterThanOrEqual(
      backWithWord + afterWord + en.connectedWithVersion,
    );
    // So does the countdown, in either state that has one.
    for (const word of [en.lostWithCountdown, en.restartingWithCountdown]) {
      expect(widthOf(THRESHOLDS.countdown)).toBeGreaterThanOrEqual(brandRow + word);
      expect(widthOf(THRESHOLDS.countdown)).toBeGreaterThanOrEqual(backWithWord + afterWord + word);
    }
    // A long word keeps the brand — and on a conversation page the back button's word — only
    // when it fits without its countdown.
    for (const word of [en.lost, en.restarting]) {
      expect(widthOf(THRESHOLDS.brandAndBackWord)).toBeGreaterThanOrEqual(brandRow + word);
      expect(widthOf(THRESHOLDS.brandAndBackWord)).toBeGreaterThanOrEqual(
        backWithWord + afterWord + word,
      );
    }
    // A short word keeps the brand down to the smallest bar it fits in.
    expect(widthOf(THRESHOLDS.brand)).toBeGreaterThanOrEqual(brandRow + en.connecting);
    // What is left below those widths fits a common phone (360 px: a 328 px bar) with the brand
    // gone: the two buttons and the word — every Chinese one at the largest text size, and the
    // English 「Connection lost」. On a conversation page (375 px: a 343 px bar) the arrow, the
    // two buttons and 「Connection lost」 too. What still cannot — the English restarting and
    // pairing sentences, the Chinese pairing sentence at the largest text size — ends in an
    // ellipsis, never a second line.
    for (const word of [NEED.word.zh.lost, NEED.word.zh.restarting, en.lost]) {
      expect(afterWord + word).toBeLessThanOrEqual(328);
    }
    expect(backArrowOnly + afterWord + en.lost).toBeLessThanOrEqual(343);
    // Inside the launcher the same, with its button: every Chinese word on a 360 px phone, and
    // on a conversation page (375 px) 「连接中断」 too. The English 「Connection lost」 there
    // ends in an ellipsis, 35 px short — never a second line.
    for (const word of [NEED.word.zh.lost, NEED.word.zh.restarting]) {
      expect(afterWord + HOME_BUTTON + word).toBeLessThanOrEqual(328);
    }
    expect(afterWord + HOME_BUTTON + en.lost).toBeLessThanOrEqual(343);
    expect(backArrowOnly + afterWord + HOME_BUTTON + NEED.word.zh.lost).toBeLessThanOrEqual(343);
  });
});

// The composer's stop key (chat-parity B1): the same contract as the header's, on the card's
// input row. It is an icon, so there is no word to break — what must hold is its size: the
// pair it forms with the send key is a flex item that never shrinks, or the text box next to
// it would squeeze the two buttons on a 320 px phone.
describe("the composer's stop key keeps its size", () => {
  it("the stop key and the pair it sits in never shrink, and a word in them never wraps", () => {
    const stop = style(".composer__stop");
    expect(stop.flex).toBe("none");
    expect(stop.width).toBe("40px");
    expect(stop.height).toBe("40px");
    expect(stop["white-space"]).toBe("nowrap");
    expect(style(".composer__actions").flex).toBe("none");
    expect(style(".composer__actions")["white-space"]).toBe("nowrap");
  });

  it("the stop key is the send key's twin on the input row, not a passenger on the toolbar", () => {
    expect(style(".composer__actions")["grid-row"]).toBe("1");
    expect(style(".composer__actions")["grid-column"]).toBe("6");
  });
});

// The reply's 重新生成 key (chat-parity C1): the same contract, on a reply's footer row beside
// the copy and speak keys. An icon again — what must hold is its size, so the row's keys are
// not squeezed on a 320 px phone and nothing in them wraps.
describe("the reply's regenerate key keeps its size", () => {
  it("the key never shrinks and wraps nothing, with the speak key's shape", () => {
    const key = style(".bubble__regenerate");
    expect(key.flex).toBe("none");
    expect(key.width).toBe("32px");
    expect(key.height).toBe("32px");
    expect(key["white-space"]).toBe("nowrap");
    const speak = style(".bubble__speak");
    expect(key.width).toBe(speak.width);
    expect(key.height).toBe(speak.height);
  });
});

// The composer's slash key (operator 2026-12-28: the "/" on a key cap): an icon at the toolbar's
// end, beside the model chip's long text. The chip never shrinks or wraps, and its picture is the
// tools' size — the bare slash had none and stood a quarter larger than the paperclip and the mic.
describe("the composer's slash key keeps its size", () => {
  it("the chip never shrinks and wraps nothing, and its picture is the tools' size", () => {
    const chip = style(".composer__chip--slash");
    expect(chip.flex).toBe("none");
    expect(chip["white-space"]).toBe("nowrap");
    const icon = style(".composer__chip--slash svg");
    const tool = style(".composer__tool svg");
    expect(icon.width).toBe(tool.width);
    expect(icon.height).toBe(tool.height);
  });
});

// The user's 编辑 key (chat-parity C2), under the last message the user sent: the same contract
// as the reply's keys — an icon, so what must hold is its size.
describe("the user's edit key keeps its size", () => {
  it("the key never shrinks and wraps nothing, with the regenerate key's shape", () => {
    const key = style(".bubble__edit");
    expect(key.flex).toBe("none");
    expect(key.width).toBe("32px");
    expect(key.height).toBe("32px");
    expect(key["white-space"]).toBe("nowrap");
    const regenerate = style(".bubble__regenerate");
    expect(key.width).toBe(regenerate.width);
    expect(key.height).toBe(regenerate.height);
  });
});

// The session list's 置顶 key and day headings (chat-parity C4): the key is an icon beside
// the name and the two acts; the heading is a word. Neither gives way at a narrow width.
describe("the session list's pin key and day headings keep their size", () => {
  it("the pin key is the other acts' shape and shrinks for nothing", () => {
    const pin = style(".info-session__pin");
    expect(pin.flex).toBe("none");
    expect(pin.width).toBe("32px");
    expect(pin.height).toBe("32px");
    expect(pin["white-space"]).toBe("nowrap");
    expect(pin.display).toBe(style(".info-session__act").display);
  });

  it("the mark of a pinned name and the day headings never wrap", () => {
    expect(style(".info-session__pin-mark").flex).toBe("none");
    expect(style(".info-session__pin-mark")["white-space"]).toBe("nowrap");
    expect(style(".info-sessions__group")["white-space"]).toBe("nowrap");
  });
});

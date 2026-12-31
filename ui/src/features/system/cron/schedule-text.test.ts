import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n, t } from "../../../i18n/index.ts";
import { describeSchedule } from "./schedule-text.ts";

// What a job card says about its schedule (2027-01-01, the 系统 page review): `0 9 * * *` is
// how a schedule is written, not how it is said. The card says 「每天 09:00」 / "Daily at 09:00"
// and keeps the expression in its detail. What the reader cannot read in words it leaves as
// written — a guess would be worse than the expression.

// `t` speaks the locale the app is in; `describeSchedule` takes the same locale for the clock.
const en = (schedule: Record<string, unknown>) => describeSchedule(schedule, "en", t);
const zh = (schedule: Record<string, unknown>) => describeSchedule(schedule, "zh-CN", t);

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(async () => {
  await i18n.setLocale("en");
});

describe("describeSchedule — a cron expression", () => {
  it("every day, with weekdays, or a day of the month", () => {
    expect(en({ kind: "cron", expr: "0 9 * * *" })).toBe("Daily at 09:00");
    expect(en({ kind: "cron", expr: "30 7 * * 1,3,5" })).toBe("Monday, Wednesday, Friday at 07:30");
    expect(en({ kind: "cron", expr: "0 8 1 * *" })).toBe("Monthly on day 1 at 08:00");
  });

  it("the same in Chinese", async () => {
    await i18n.setLocale("zh-CN");
    expect(zh({ kind: "cron", expr: "0 9 * * *" })).toBe("每天 09:00");
    expect(zh({ kind: "cron", expr: "30 7 * * 1,3,5" })).toBe("每周一、三、五 07:30");
    expect(zh({ kind: "cron", expr: "0 8 1 * *" })).toBe("每月 1 日 08:00");
    expect(zh({ kind: "cron", expr: "0 9 * * 0,6" })).toBe("每周六、日 09:00");
  });

  it("weekday 7 is Sunday, and the days read Monday first", () => {
    expect(en({ kind: "cron", expr: "0 9 * * 7" })).toBe("Sunday at 09:00");
    expect(en({ kind: "cron", expr: "0 9 * * 5,1,0" })).toBe("Monday, Friday, Sunday at 09:00");
    expect(en({ kind: "cron", expr: "0 9 * * 1,1" })).toBe("Monday at 09:00");
  });

  it("keeps what it cannot read as written", () => {
    const unreadable = [
      "*/5 9-17 * * *",
      "0 9 * * mon-fri",
      "0 9 1 1 *",
      "0 0 12 * * ?",
      "0 60 * * *",
      "0 9 * * 8",
    ];
    for (const expr of unreadable) {
      expect(en({ kind: "cron", expr }), expr).toBe(expr);
    }
    // Nothing written is nothing said.
    expect(en({ kind: "cron", expr: "" })).toBe("—");
  });
});

describe("describeSchedule — an interval", () => {
  it("in the largest unit that divides it, and in the reader's words", () => {
    const cases: Array<[number, string]> = [
      [86_400_000, "Daily"],
      [172_800_000, "Every 2 days"],
      [3_600_000, "Hourly"],
      [7_200_000, "Every 2 hours"],
      [5_400_000, "Every 90 minutes"],
      [60_000, "Every minute"],
      [30_000, "Every 30 seconds"],
      [1_000, "Every second"],
    ];
    for (const [everyMs, english] of cases) {
      expect(en({ kind: "every", everyMs }), String(everyMs)).toBe(english);
    }
  });

  it("the same in Chinese", async () => {
    await i18n.setLocale("zh-CN");
    const cases: Array<[number, string]> = [
      [86_400_000, "每天"],
      [3_600_000, "每小时"],
      [7_200_000, "每 2 小时"],
      [5_400_000, "每 90 分钟"],
      [60_000, "每分钟"],
      [30_000, "每 30 秒"],
      [1_000, "每秒"],
    ];
    for (const [everyMs, chinese] of cases) {
      expect(zh({ kind: "every", everyMs }), String(everyMs)).toBe(chinese);
    }
  });

  it("an interval it cannot place is the number of seconds, never a blank", () => {
    // A minute and a half is 90 seconds, not 「1.5 minutes」.
    expect(en({ kind: "every", everyMs: 90_000 })).toBe("Every 90 seconds");
    expect(en({ kind: "every", everyMs: 1_500 })).toBe("Every 2 seconds");
    expect(en({ kind: "every", everyMs: 999 })).toBe("Every second");
    // A non-positive interval is nothing a job can run on; the card has nothing to say.
    expect(en({ kind: "every", everyMs: 0 })).toBe("—");
    expect(en({ kind: "every", everyMs: -60_000 })).toBe("—");
    expect(en({ kind: "every" })).toBe("—");
  });
});

describe("describeSchedule — one time", () => {
  it("a date and a clock time in the reader's language, not the wire's ISO string", () => {
    const at = { kind: "at", at: "2027-01-01T09:00:00.000Z" };
    // The hour depends on the reader's clock; the year does not, anywhere on Earth.
    expect(en(at)).toMatch(/^Once, .*2027/);
    expect(en(at)).not.toContain("T09:00:00.000Z");
  });

  it("the same in Chinese", async () => {
    await i18n.setLocale("zh-CN");
    expect(zh({ kind: "at", at: "2027-01-01T09:00:00.000Z" })).toMatch(/^一次：.*2027/);
  });

  it("a time it cannot read stays as written", () => {
    expect(en({ kind: "at", at: "next tuesday" })).toBe("Once, next tuesday");
  });
});

describe("describeSchedule — nothing it knows", () => {
  it("a dash", async () => {
    expect(en({})).toBe("—");
    expect(en({ kind: "cron" })).toBe("—");
    await i18n.setLocale("zh-CN");
    expect(zh({ kind: "solar" })).toBe("—");
  });
});

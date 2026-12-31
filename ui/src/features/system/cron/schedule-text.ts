import type { Locale } from "../../../i18n/lib/types.ts";

// What a job card says about its schedule (2027-01-01, the 系统 page review). The card used to
// carry the expression as written — `0 9 * * *`, `every 3600000ms` — which is how a schedule is
// stored, not how it is said. This reads the three kinds the gateway stores (cron / every / at)
// and says them in the reader's words: 「每天 09:00」, "Daily at 09:00", 「每小时」, "Hourly".
// What it cannot read in words it returns as written: a wrong sentence would be worse than the
// expression, which is at least true.

type Translate = (key: string, params?: Record<string, string>) => string;

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Cron's day-of-week numbers in reading order: Monday first, Sunday last. */
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

type ParsedCron =
  | { kind: "daily"; time: string }
  | { kind: "weekly"; days: number[]; time: string }
  | { kind: "monthly"; day: number; time: string };

const isInt = (value: string): boolean => /^\d{1,2}$/.test(value);

/** `9`, `09` → 「09:00」. */
const clock = (hour: string, minute: string): string =>
  `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;

/**
 * The shapes a person writes — `M H * * *` (every day), `M H * * D[,D…]` (weekdays, 0 and 7
 * both Sunday), `M H D * *` (a day of the month). Steps, ranges, lists of minutes, a month
 * field, names and a sixth field are not read; the caller shows the expression.
 */
export function readCronExpression(expr: string): ParsedCron | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    return null;
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (month !== "*" || !isInt(minute) || !isInt(hour)) {
    return null;
  }
  if (Number(minute) > 59 || Number(hour) > 23) {
    return null;
  }
  const time = clock(hour, minute);
  if (dayOfMonth === "*" && dayOfWeek === "*") {
    return { kind: "daily", time };
  }
  if (dayOfMonth === "*" && dayOfWeek !== "*") {
    const days = new Set<number>();
    for (const part of dayOfWeek.split(",")) {
      if (!isInt(part)) {
        return null;
      }
      const number = Number(part);
      if (number > 7) {
        return null;
      }
      days.add(number % 7);
    }
    return { kind: "weekly", days: WEEKDAY_ORDER.filter((day) => days.has(day)), time };
  }
  if (
    dayOfWeek === "*" &&
    isInt(dayOfMonth) &&
    Number(dayOfMonth) >= 1 &&
    Number(dayOfMonth) <= 31
  ) {
    return { kind: "monthly", day: Number(dayOfMonth), time };
  }
  return null;
}

function everyText(everyMs: number, t: Translate): string {
  const units: Array<[number, string]> = [
    [DAY, "day"],
    [HOUR, "hour"],
    [MINUTE, "minute"],
  ];
  for (const [size, unit] of units) {
    if (everyMs % size === 0) {
      const count = everyMs / size;
      return count === 1
        ? t(`cron.schedule.${unit}.one`)
        : t(`cron.schedule.${unit}.other`, { n: String(count) });
    }
  }
  // Not a whole minute: whole seconds, never 「every 1 seconds」 and never zero.
  const seconds = Math.max(1, Math.round(everyMs / 1_000));
  return seconds === 1
    ? t("cron.schedule.second.one")
    : t("cron.schedule.second.other", { n: String(seconds) });
}

function onceText(at: string, locale: Locale, t: Translate): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) {
    return t("cron.schedule.once", { time: at });
  }
  return t("cron.schedule.once", {
    time: date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }),
  });
}

/** One line a person can read, for the job card's head. 「—」 when there is nothing to say. */
export function describeSchedule(
  schedule: Record<string, unknown>,
  locale: Locale,
  t: Translate,
): string {
  if (schedule.kind === "every") {
    const everyMs = schedule.everyMs;
    if (typeof everyMs !== "number" || !Number.isFinite(everyMs) || everyMs <= 0) {
      return "—";
    }
    return everyText(everyMs, t);
  }
  if (schedule.kind === "at" && typeof schedule.at === "string") {
    return onceText(schedule.at, locale, t);
  }
  if (schedule.kind === "cron" && typeof schedule.expr === "string") {
    const parsed = readCronExpression(schedule.expr);
    if (!parsed) {
      return schedule.expr || "—";
    }
    const listSep = t("cron.schedule.listSep");
    switch (parsed.kind) {
      case "daily":
        return t("cron.schedule.daily", { time: parsed.time });
      case "weekly": {
        const days = parsed.days.map((day) => t(`cron.schedule.weekday.${day}`)).join(listSep);
        return t("cron.schedule.weekly", { days, time: parsed.time });
      }
      case "monthly":
        return t("cron.schedule.monthly", {
          day: String(parsed.day),
          time: parsed.time,
        });
    }
  }
  return "—";
}

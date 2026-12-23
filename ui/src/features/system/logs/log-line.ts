// One line of the gateway's log, laid out for reading.
//
// The gateway writes its log as JSON lines (the logger's file format): the call's arguments
// under numeric keys — for a subsystem logger the first is its {"subsystem":"…"} tag — with
// `_meta` (level, date) and `time` beside them. Read as text a line says nothing (live
// 2026-12-23: the page showed `{"0":"{\"subsystem\":\"gateway/reload\"}","1":"config reload
// skipped…"…}`), so a line is laid out as time · level · [subsystem] · message, and the line
// itself stays at hand. A line that is not of this shape is shown as it is.

export type LogLineView = {
  /** The time, the level, the subsystem in brackets, then the message and its attached values. */
  text: string;
  /** The logger's level (INFO, WARN, ERROR…) when the line says it. */
  level: string | null;
  /** The line as the file holds it. */
  raw: string;
};

const NUMERIC_KEY = /^\d+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A JSON text becomes what it holds; anything else is given back as it is. */
function parse(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/** The call's arguments, in the order they were given (the numeric keys ascending). */
function argsOf(record: Record<string, unknown>): unknown[] {
  return Object.keys(record)
    .filter((key) => NUMERIC_KEY.test(key))
    .toSorted((a, b) => Number(a) - Number(b))
    .map((key) => record[key]);
}

const words = (value: unknown): string =>
  typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));

/** The logger's time (`2026-12-22T17:29:52.307+08:00`), or a number of milliseconds, in the
 *  reader's own clock: `12-22 17:29:52`. */
function clock(value: unknown): string | null {
  const date =
    typeof value === "number"
      ? new Date(value)
      : typeof value === "string" && ISO_DATE.test(value)
        ? new Date(value)
        : null;
  if (!date || Number.isNaN(date.getTime())) {
    return null;
  }
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function viewLogLine(line: string): LogLineView {
  const record = asRecord(parse(line));
  const meta = record ? asRecord(record._meta) : null;
  if (!record || !meta) {
    return { text: line, level: null, raw: line };
  }
  const args = argsOf(record);
  let tag: string | null = null;
  let message = args;
  const first = asRecord(parse(args[0]));
  if (first && typeof first.subsystem === "string") {
    tag = first.subsystem;
    // Anything else the tag carried stays with the message.
    const carried = Object.fromEntries(
      Object.entries(first).filter(([key]) => key !== "subsystem"),
    );
    message = [...(Object.keys(carried).length > 0 ? [carried] : []), ...args.slice(1)];
  }
  const level = typeof meta.logLevelName === "string" ? meta.logLevelName : null;
  const said = message.map(words).join(" ");
  const text = [
    clock(record.time ?? meta.date),
    level === null ? null : level.padEnd(5).trim(),
    tag === null ? null : `[${tag}]`,
    said,
  ]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join(" ");
  return { text, level, raw: line };
}

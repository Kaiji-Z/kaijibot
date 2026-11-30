/**
 * Data tasks t07–t12: one or two input files, two deliverables each, like
 * t01–t06 in data-a.ts.
 */

import { intBetween, pick, range, shuffle } from "../rnd.js";
import { formatDecimals, readLines, readText, round, writeText } from "../task-fs.js";
import {
  checkJsonEquals,
  checkLines,
  checkNumber,
  checkSingleLine,
  isPlainObject,
  jsonText,
  loadArray,
  loadRecord,
  numberArrayField,
  readRecord,
} from "./check-helpers.js";
import { T04_NAMES, checkTextEquals, pad, sum } from "./shared.js";
import { allOf, dataPrompt, fail, type AbTask } from "./types.js";

/* ---------------------------------- t07 ---------------------------------- */

const T07_OFFSETS = [
  "+08:00",
  "-04:00",
  "+00:00",
  "+05:30",
  "-07:00",
  "+09:00",
  "+02:00",
  "-03:00",
];
type TzEvent = { id: string; local: string; offset: string };

function toUtc(event: TzEvent): Date {
  return new Date(`${event.local}${event.offset}`);
}

function loadEvents(dir: string): TzEvent[] {
  return loadArray(dir, "events.json").map((entry) => {
    const record = isPlainObject(entry) ? entry : {};
    return { id: String(record.id), local: String(record.local), offset: String(record.offset) };
  });
}

function t07Expected(dir: string): { utc: unknown[]; earliest: string } {
  const events = loadEvents(dir);
  const utc = events.map((event) => ({
    id: event.id,
    utc: toUtc(event).toISOString().slice(0, 19).replace("T", " "),
  }));
  const earliest = events.reduce((best, event) => (toUtc(event) < toUtc(best) ? event : best), {
    id: "",
    local: "2999-01-01T00:00:00",
    offset: "+00:00",
  });
  return { utc, earliest: earliest.id };
}

const t07: AbTask = {
  id: "t07",
  title: "Local times to UTC",
  inputs: ["events.json"],
  outputs: ["utc.json", "earliest.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const events = range(12).map((index) => ({
      id: `EV-${index + 1}`,
      local: `2026-06-${pad(intBetween(rnd, 1, 28))}T${pad(intBetween(rnd, 0, 23))}:${pad(intBetween(rnd, 0, 59))}:${pad(intBetween(rnd, 0, 59))}`,
      offset: pick(rnd, T07_OFFSETS),
    }));
    const first = events[0];
    if (
      new Set(events.map((event) => toUtc(event).getTime())).size !== events.length &&
      first !== undefined
    ) {
      // A repeated instant would make `earliest.txt` ambiguous; move one event off the others.
      first.local = `2026-06-01T00:00:12`;
    }
    writeText(dir, "events.json", jsonText(events));
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t07.inputs,
      outputs: t07.outputs,
      rules: [
        "每个事件有 `id`、`local`（本地时间）和 `offset`（相对 UTC 的时区偏移）。",
        '`utc.json`：一个 JSON 数组，顺序与输入相同，每项是 `{"id": ..., "utc": ...}`，其中 utc 是换算成 UTC 的时间，格式 `YYYY-MM-DD HH:MM:SS`。',
        "`earliest.txt`：UTC 时间最早的那个事件的 id（只有这一个值）。",
      ],
    }),
  solve: (dir) => {
    const expected = t07Expected(dir);
    writeText(dir, "utc.json", jsonText(expected.utc));
    writeText(dir, "earliest.txt", `${expected.earliest}\n`);
  },
  check: (dir) => {
    const expected = t07Expected(dir);
    return allOf(
      checkJsonEquals(dir, "utc.json", expected.utc),
      checkSingleLine(dir, "earliest.txt", expected.earliest),
    );
  },
};

/* ---------------------------------- t08 ---------------------------------- */

type Measures = { distances_miles: number[]; weights_lb: number[]; temps_f: number[] };

function loadMeasures(dir: string): Measures {
  const value = loadRecord(dir, "measures.json");
  const arrayOf = (field: string): number[] => {
    const entries = value[field];
    return Array.isArray(entries) ? entries.map(Number) : [];
  };
  return {
    distances_miles: arrayOf("distances_miles"),
    weights_lb: arrayOf("weights_lb"),
    temps_f: arrayOf("temps_f"),
  };
}

type Metric = { distances_km: number[]; weights_kg: number[]; temps_c: number[] };

function t08Expected(dir: string): { metric: Metric; totalKm: number } {
  const measures = loadMeasures(dir);
  return {
    metric: {
      distances_km: measures.distances_miles.map((miles) => round(miles * 1.609344, 3)),
      weights_kg: measures.weights_lb.map((pounds) => round(pounds * 0.45359237, 3)),
      temps_c: measures.temps_f.map((fahrenheit) => round(((fahrenheit - 32) * 5) / 9, 2)),
    },
    totalKm: round(sum(measures.distances_miles) * 1.609344, 3),
  };
}

const t08: AbTask = {
  id: "t08",
  title: "Imperial to metric conversion",
  inputs: ["measures.json"],
  outputs: ["metric.json", "total_km.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const measures: Measures = {
      distances_miles: range(5).map(() => intBetween(rnd, 15, 1204) / 10),
      weights_lb: range(5).map(() => intBetween(rnd, 1, 400)),
      temps_f: range(5).map(() => intBetween(rnd, -20, 110)),
    };
    writeText(dir, "measures.json", jsonText(measures));
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t08.inputs,
      outputs: t08.outputs,
      rules: [
        "英里换算成千米用 1.609344，磅换算成千克用 0.45359237，华氏度换算成摄氏度用 (F − 32) × 5 ÷ 9。",
        '`metric.json`：一个 JSON 对象 `{"distances_km": [...], "weights_kg": [...], "temps_c": [...]}`，三个数组分别与输入数组一一对应；千米和千克保留三位小数，摄氏度保留两位小数。',
        "`total_km.txt`：所有英里数之和换算成千米，保留三位小数。",
      ],
    }),
  solve: (dir) => {
    const expected = t08Expected(dir);
    writeText(dir, "metric.json", jsonText(expected.metric));
    writeText(dir, "total_km.txt", `${formatDecimals(expected.totalKm, 3)}\n`);
  },
  check: (dir) => {
    const expected = t08Expected(dir);
    const record = readRecord(dir, "metric.json");
    if (!record.ok) {
      return fail(record.reason);
    }
    const problem =
      numberArrayField(record.value, "distances_km", expected.metric.distances_km, 0.0006) ??
      numberArrayField(record.value, "weights_kg", expected.metric.weights_kg, 0.0006) ??
      numberArrayField(record.value, "temps_c", expected.metric.temps_c, 0.006);
    if (problem) {
      return fail(problem);
    }
    return checkNumber(dir, "total_km.txt", expected.totalKm, 0.0006);
  },
};

/* ---------------------------------- t09 ---------------------------------- */

function loadMatrix(dir: string, rel: string): number[][] {
  return loadArray(dir, rel).map((row) =>
    Array.isArray(row) ? row.map((cell) => Number(cell)) : [],
  );
}

function t09Expected(dir: string): number[][] {
  const a = loadMatrix(dir, "a.json");
  const b = loadMatrix(dir, "b.json");
  const firstRow = b[0];
  if (firstRow === undefined) {
    return [];
  }
  return a.map((row) =>
    firstRow.map((_, column) =>
      sum(
        row.map((cell, inner) => {
          const bRow = b[inner];
          return bRow === undefined ? 0 : cell * bRow[column];
        }),
      ),
    ),
  );
}

const t09: AbTask = {
  id: "t09",
  title: "Matrix product",
  inputs: ["a.json", "b.json"],
  outputs: ["product.json"],
  calls: "2 reads + 1 write",
  build: (dir, rnd) => {
    const matrix = (rows: number, columns: number): number[][] =>
      range(rows).map(() => range(columns).map(() => intBetween(rnd, 0, 9)));
    writeText(dir, "a.json", jsonText(matrix(4, 3)));
    writeText(dir, "b.json", jsonText(matrix(3, 5)));
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t09.inputs,
      outputs: t09.outputs,
      rules: [
        "`a.json` 是 4×3 矩阵，`b.json` 是 3×5 矩阵，都是整数的二维数组（数组的数组）。",
        "`product.json`：它们的矩阵乘积 a × b，一个 4×5 的整数二维数组。",
      ],
    }),
  solve: (dir) => {
    writeText(dir, "product.json", jsonText(t09Expected(dir)));
  },
  check: (dir) => checkJsonEquals(dir, "product.json", t09Expected(dir)),
};

/* ---------------------------------- t10 ---------------------------------- */

type Semver = { core: number[]; pre: string[] };

function parseSemver(version: string): Semver {
  const [core = "", pre = ""] = version.split("-", 2);
  return { core: core.split(".").map(Number), pre: pre === "" ? [] : pre.split(".") };
}

function compareSemver(a: Semver, b: Semver): number {
  for (let index = 0; index < 3; index += 1) {
    const left = a.core[index];
    const right = b.core[index];
    const difference = (left === undefined ? 0 : left) - (right === undefined ? 0 : right);
    if (difference !== 0) {
      return difference;
    }
  }
  if (a.pre.length === 0 || b.pre.length === 0) {
    if (a.pre.length === b.pre.length) {
      return 0;
    }
    return a.pre.length === 0 ? 1 : -1;
  }
  const length = Math.max(a.pre.length, b.pre.length);
  for (let index = 0; index < length; index += 1) {
    const left = a.pre[index];
    const right = b.pre[index];
    if (left === undefined) {
      return -1;
    }
    if (right === undefined) {
      return 1;
    }
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const difference = Number(left) - Number(right);
      if (difference !== 0) {
        return difference;
      }
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (left !== right) {
      return left < right ? -1 : 1;
    }
  }
  return 0;
}

function loadVersions(dir: string): string[] {
  const lines = readLines(dir, "versions.txt");
  return lines.ok ? lines.lines.map((line) => line.trim()).filter((line) => line !== "") : [];
}

function t10Expected(dir: string): string[] {
  return loadVersions(dir).toSorted((a, b) => {
    const difference = compareSemver(parseSemver(a), parseSemver(b));
    return difference !== 0 ? difference : a < b ? -1 : 1;
  });
}

const T10_VERSIONS = [
  "1.0.0",
  "1.0.0-alpha",
  "1.0.0-alpha.1",
  "1.0.0-alpha.beta",
  "1.0.0-beta",
  "1.0.0-beta.2",
  "1.0.0-beta.11",
  "1.0.0-rc.1",
  "2.0.0",
  "2.1.0",
  "2.1.1",
  "1.10.0",
  "1.2.0",
  "0.9.9",
  "10.0.1",
  "1.0.10",
  "3.0.0-alpha",
  "3.0.0-beta.10",
  "3.0.0-beta.9",
  "0.1.0",
  "1.0.0-1",
  "2.0.0-rc",
  "2.0.0-rc.1",
  "1.11.0",
];

const t10: AbTask = {
  id: "t10",
  title: "Sort semantic versions",
  inputs: ["versions.txt"],
  outputs: ["sorted.txt", "latest.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    writeText(dir, "versions.txt", shuffle(rnd, T10_VERSIONS).join("\n") + "\n");
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t10.inputs,
      outputs: t10.outputs,
      rules: [
        "按语义化版本的先后从低到高排序。规则：主版本号.次版本号.修订号依次比较，按数值比；三者都相同时，没有预发布标识的版本更高；预发布标识按 `.` 分段逐段比较，数字段按数值比且低于字母段，字母段按字典序；前面都相同时段数多的更高。",
        "`sorted.txt`：每行一个版本，从低到高。",
        "`latest.txt`：其中最高的版本号（只有这一个值）。",
      ],
    }),
  solve: (dir) => {
    const expected = t10Expected(dir);
    writeText(dir, "sorted.txt", expected.join("\n") + "\n");
    writeText(dir, "latest.txt", `${expected[expected.length - 1]}\n`);
  },
  check: (dir) => {
    const expected = t10Expected(dir);
    return allOf(
      checkLines(dir, "sorted.txt", expected),
      checkSingleLine(dir, "latest.txt", expected[expected.length - 1]),
    );
  },
};

/* ---------------------------------- t11 ---------------------------------- */

const T11_SENTENCES = [
  "The quick brown fox jumps over the lazy dog",
  "Pack my box with five dozen liquor jugs",
  "Sphinx of black quartz judge my vow",
  "How vexingly quick daft zebras jump",
  "Bright vixens jump dozy fowl quack",
  "Jackdaws love my big sphinx of quartz",
];

function shiftText(text: string, shift: number): string {
  return text.replace(/[a-z]/gi, (letter) => {
    const base = letter >= "a" ? 97 : 65;
    return String.fromCharCode(((letter.charCodeAt(0) - base + shift + 26) % 26) + base);
  });
}

function t11Expected(dir: string): string {
  return shiftText(readText(dir, "cipher.txt").trim(), -3);
}

const t11: AbTask = {
  id: "t11",
  title: "Decode a Caesar cipher",
  inputs: ["cipher.txt"],
  outputs: ["plain.txt", "word_count.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const chosen = shuffle(rnd, T11_SENTENCES).slice(0, 3);
    writeText(dir, "cipher.txt", `${shiftText(chosen.join(" "), 3)}\n`);
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t11.inputs,
      outputs: t11.outputs,
      rules: [
        "`cipher.txt` 是一段英文，加密方法是把每个字母在字母表中向后移 3 位（a→d，x→a），大小写保持不变，空格和标点不变。",
        "`plain.txt`：解密后的原文，写成一行，不要加引号或说明。",
        "`word_count.txt`：原文的单词数（按空白切分，一个整数）。",
      ],
    }),
  solve: (dir) => {
    const plain = t11Expected(dir);
    writeText(dir, "plain.txt", `${plain}\n`);
    writeText(dir, "word_count.txt", `${plain.split(/\s+/).length}\n`);
  },
  check: (dir) => {
    const plain = t11Expected(dir);
    return allOf(
      checkTextEquals(dir, "plain.txt", plain),
      checkNumber(dir, "word_count.txt", plain.split(/\s+/).length, 0),
    );
  },
};

/* ---------------------------------- t12 ---------------------------------- */

const T12_TEMPLATE = [
  "Hi {{name}},",
  "Your order #{{order}} ships to {{city}} on {{date}}.",
  "Items in this box: {{count}}",
  "Thanks for shopping with us, {{name}}!",
];
const T12_CITIES = ["Osaka", "Lyon", "Porto", "Kyiv", "Denver", "Suva", "Tromso"];

function loadTemplateData(dir: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(loadRecord(dir, "data.json")).map(([key, entry]) => [key, String(entry)]),
  );
}

function t12Expected(dir: string): string {
  const data = loadTemplateData(dir);
  return T12_TEMPLATE.join("\n").replace(/\{\{(\w+)\}\}/g, (_match, key: string) => data[key]);
}

const t12: AbTask = {
  id: "t12",
  title: "Render a template",
  inputs: ["template.txt", "data.json"],
  outputs: ["out.txt"],
  calls: "2 reads + 1 write",
  build: (dir, rnd) => {
    const data = {
      name: pick(rnd, T04_NAMES),
      order: String(intBetween(rnd, 10000, 99999)),
      city: pick(rnd, T12_CITIES),
      date: `2026-07-${pad(intBetween(rnd, 1, 28))}`,
      count: String(intBetween(rnd, 1, 9)),
    };
    writeText(dir, "template.txt", T12_TEMPLATE.join("\n") + "\n");
    writeText(dir, "data.json", jsonText(data));
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t12.inputs,
      outputs: t12.outputs,
      rules: [
        "把 `template.txt` 里的每个 `{{键}}` 占位符替换成 `data.json` 中同名键的值，其它字符保持原样（包括换行）。",
        "结果写入 `out.txt`。",
      ],
    }),
  solve: (dir) => {
    writeText(dir, "out.txt", `${t12Expected(dir)}\n`);
  },
  check: (dir) => checkTextEquals(dir, "out.txt", t12Expected(dir)),
};

export const DATA_TASKS_B: readonly AbTask[] = [t07, t08, t09, t10, t11, t12];

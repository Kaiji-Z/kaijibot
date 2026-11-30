/**
 * Multi-file tasks t13–t19: several inputs or several deliverables, so the
 * file-tool-only prompt cannot be finished with fewer than three tool calls.
 */

import { intBetween, pick, range, shuffle } from "../rnd.js";
import { fileExists, normalizeLines, readText, writeText } from "../task-fs.js";
import { checkJsonEquals, checkLines, checkNumber, jsonText, loadRecord } from "./check-helpers.js";
import { allOf, dataPrompt, fail, type AbTask, type CheckResult } from "./types.js";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Raw lines of a fixture, without the trailing newline. */
function fixtureLines(dir: string, rel: string): string[] {
  return normalizeLines(readText(dir, rel));
}

function checkRawLines(dir: string, rel: string, expected: readonly string[]): CheckResult {
  if (!fileExists(dir, rel)) {
    return fail(`${rel} is missing`);
  }
  return checkLines(dir, rel, expected);
}

/* ---------------------------------- t13 ---------------------------------- */

const T13_CATEGORIES = ["cables", "hardware"];
const T13_PARTS = ["alpha", "bravo", "charlie"];

function t13RelPaths(): string[] {
  return T13_CATEGORIES.flatMap((category) =>
    T13_PARTS.map((part) => `parts/${category}/${part}.txt`),
  ).toSorted();
}

type StockEntry = { name: string; count: number };

function loadStock(dir: string): StockEntry[] {
  return t13RelPaths().map((rel) => ({
    name: rel.replace(/^parts\//, "").replace(/\.txt$/, ""),
    count: Number(readText(dir, rel).trim()),
  }));
}

function t13Expected(dir: string): { low: string[]; total: number } {
  const stock = loadStock(dir).toSorted((a, b) => (a.name < b.name ? -1 : 1));
  return {
    low: stock.filter((entry) => entry.count < 20).map((entry) => `${entry.name}: ${entry.count}`),
    total: sum(stock.map((entry) => entry.count)),
  };
}

const t13: AbTask = {
  id: "t13",
  title: "Low-stock report over six files",
  inputs: t13RelPaths(),
  outputs: ["low_stock.txt", "stock_total.txt"],
  calls: "6 reads + 2 writes",
  build: (dir, rnd) => {
    const lowCount = intBetween(rnd, 2, 4);
    const paths = t13RelPaths();
    const counts: number[] = [];
    for (let position = 0; position < paths.length; position += 1) {
      counts.push(position < lowCount ? intBetween(rnd, 0, 19) : intBetween(rnd, 20, 60));
    }
    const assigned = shuffle(rnd, counts);
    paths.forEach((rel, index) => {
      const count = assigned[index];
      if (count !== undefined) {
        writeText(dir, rel, `${count}\n`);
      }
    });
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t13.inputs,
      outputs: t13.outputs,
      rules: [
        "每个输入文件的内容是一个整数（库存数）；路径是 `parts/类别/零件名.txt`。",
        "`low_stock.txt`：库存数小于 20 的零件，每行 `类别/零件名: 库存数`（冒号后一个空格），按路径字典序排列。",
        "`stock_total.txt`：所有零件库存数之和（一个整数）。",
      ],
    }),
  solve: (dir) => {
    const expected = t13Expected(dir);
    writeText(dir, "low_stock.txt", expected.low.join("\n") + "\n");
    writeText(dir, "stock_total.txt", `${expected.total}\n`);
  },
  check: (dir) => {
    const expected = t13Expected(dir);
    return allOf(
      checkLines(dir, "low_stock.txt", expected.low),
      checkNumber(dir, "stock_total.txt", expected.total, 0),
    );
  },
};

/* ---------------------------------- t14 ---------------------------------- */

const T14_NAMES = [
  "Alice",
  "Benjamin",
  "Carla",
  "Dmitri",
  "Elena",
  "Farid",
  "Grace",
  "Hiro",
  "Ingrid",
  "Jamal",
  "Kira",
  "Liam",
];

type Order = { id: string; customer: string; total: string };

function loadOrders(dir: string): Order[] {
  const rows = fixtureLines(dir, "orders.csv").slice(1);
  return rows.map((row) => {
    const [id, customer, total] = row.split(",");
    return { id, customer, total };
  });
}

function loadCustomers(dir: string): Map<string, string> {
  return new Map(
    fixtureLines(dir, "customers.csv")
      .slice(1)
      .map((line) => {
        const [id, name] = line.split(",");
        return [id, name];
      }),
  );
}

function t14Expected(dir: string): { summary: string[]; missing: string[] } {
  const customers = loadCustomers(dir);
  const orders = loadOrders(dir);
  const known = orders
    .filter((order) => customers.has(order.customer))
    .toSorted((a, b) => Number(a.id) - Number(b.id));
  const missing = new Set(
    orders.filter((order) => !customers.has(order.customer)).map((order) => order.customer),
  );
  return {
    summary: known.map((order) => {
      const name = customers.get(order.customer);
      return `${order.id},${name === undefined ? "" : name},${order.total}`;
    }),
    missing: [...missing].toSorted(),
  };
}

const t14: AbTask = {
  id: "t14",
  title: "Join orders with customers",
  inputs: ["orders.csv", "customers.csv"],
  outputs: ["summary.csv", "missing.txt"],
  calls: "2 reads + 2 writes",
  build: (dir, rnd) => {
    const customers = shuffle(rnd, T14_NAMES).map((name, index) => ({
      id: `C-${pad(index + 1)}`,
      name,
    }));
    const orphanPosition = intBetween(rnd, 0, 14);
    const orders: Order[] = range(15).map((index) => ({
      id: String(1001 + index),
      customer: index === orphanPosition ? "C-99" : pick(rnd, customers).id,
      total: (intBetween(rnd, 500, 99999) / 100).toFixed(2),
    }));
    const orderLines = shuffle(rnd, orders).map(
      (order) => `${order.id},${order.customer},${order.total}`,
    );
    writeText(dir, "orders.csv", ["order_id,customer_id,total", ...orderLines].join("\n") + "\n");
    writeText(
      dir,
      "customers.csv",
      ["customer_id,name", ...customers.map((customer) => `${customer.id},${customer.name}`)].join(
        "\n",
      ) + "\n",
    );
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t14.inputs,
      outputs: t14.outputs,
      rules: [
        "`orders.csv`（列：order_id, customer_id, total）和 `customers.csv`（列：customer_id, name）都是带表头的 CSV。",
        "`summary.csv`：表头 `order_id,name,total`；只包含能在 customers.csv 里找到 customer_id 的订单；按 order_id 从小到大排列；total 照抄原值。",
        "`missing.txt`：在 orders.csv 里出现、但 customers.csv 里没有的 customer_id，去重后每行一个，按字典序。",
      ],
    }),
  solve: (dir) => {
    const expected = t14Expected(dir);
    writeText(dir, "summary.csv", ["order_id,name,total", ...expected.summary].join("\n") + "\n");
    writeText(dir, "missing.txt", expected.missing.join("\n") + "\n");
  },
  check: (dir) => {
    const expected = t14Expected(dir);
    return allOf(
      checkLines(dir, "summary.csv", ["order_id,name,total", ...expected.summary]),
      checkLines(dir, "missing.txt", expected.missing),
    );
  },
};

/* ---------------------------------- t15 ---------------------------------- */

const T15_FILES = range(5).map((index) => `notes/note-${index + 1}.md`);
const T15_VARIANTS = ["KaijiBot", "kaijibot", "KAIJIBOT", "Kaijibot"];
const T15_DECOYS = ["KaijiBots", "OpenKaijiBot", "kaijibot2"];

function countMentions(text: string): number {
  const matches = text.match(/(?<![A-Za-z0-9])kaijibot(?![A-Za-z0-9])/gi);
  return matches === null ? 0 : matches.length;
}

function t15Expected(dir: string): { counts: Record<string, number>; total: number } {
  const entries = T15_FILES.map(
    (rel) => [rel, countMentions(readText(dir, rel))] as const,
  ).toSorted(([a], [b]) => (a < b ? -1 : 1));
  return { counts: Object.fromEntries(entries), total: sum(entries.map(([, count]) => count)) };
}

const t15: AbTask = {
  id: "t15",
  title: "Whole-word mentions over five notes",
  inputs: T15_FILES,
  outputs: ["mentions.json", "mentions_total.txt"],
  calls: "5 reads + 2 writes",
  build: (dir, rnd) => {
    for (const rel of T15_FILES) {
      const lines: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        const mentions = intBetween(rnd, 0, 2);
        const parts = [`Day ${intBetween(rnd, 1, 28)}: recorded ${intBetween(rnd, 1, 40)} events`];
        for (let mention = 0; mention < mentions; mention += 1) {
          parts.push(`${pick(rnd, T15_VARIANTS)} handled item ${intBetween(rnd, 1, 90)}`);
        }
        if (rnd() < 0.5) {
          parts.push(`${pick(rnd, T15_DECOYS)} was mentioned elsewhere`);
        }
        lines.push(`${parts.join("; ")}.`);
      }
      writeText(dir, rel, `${lines.join("\n")}\n`);
    }
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t15.inputs,
      outputs: t15.outputs,
      rules: [
        "统计 `kaijibot` 这个单词在每个文件里出现的次数：不区分大小写，但必须是独立的单词（前后不能紧连字母或数字，例如 `KaijiBots`、`OpenKaijiBot`、`kaijibot2` 都不算）。",
        "`mentions.json`：一个 JSON 对象，键是文件的相对路径（如 `notes/note-1.md`），值是出现次数；没有出现的文件也要列出（值为 0）；按键名字典序。",
        "`mentions_total.txt`：所有文件的总次数（一个整数）。",
      ],
    }),
  solve: (dir) => {
    const expected = t15Expected(dir);
    writeText(dir, "mentions.json", jsonText(expected.counts));
    writeText(dir, "mentions_total.txt", `${expected.total}\n`);
  },
  check: (dir) => {
    const expected = t15Expected(dir);
    return allOf(
      checkJsonEquals(dir, "mentions.json", expected.counts),
      checkNumber(dir, "mentions_total.txt", expected.total, 0),
    );
  },
};

/* ---------------------------------- t16 ---------------------------------- */

function t16Expected(dir: string): { plan: string[]; unmapped: string[] } {
  const mapping = loadRecord(dir, "mapping.json");
  const files = fixtureLines(dir, "files.txt").toSorted();
  const plan: string[] = [];
  const unmapped: string[] = [];
  for (const file of files) {
    const replacement = mapping[file];
    if (typeof replacement === "string") {
      plan.push(`${file}\t${replacement}`);
    } else {
      unmapped.push(file);
    }
  }
  return { plan, unmapped };
}

const t16: AbTask = {
  id: "t16",
  title: "Rename plan from mapping and file list",
  inputs: ["mapping.json", "files.txt"],
  outputs: ["plan.tsv", "unmapped.txt"],
  calls: "2 reads + 2 writes",
  build: (dir, rnd) => {
    const mapping: Record<string, string> = {};
    for (let index = 0; index < 12; index += 1) {
      mapping[`file_${101 + index * 3}.bak`] = `file-${101 + index * 3}.bak`;
    }
    const olds = shuffle(rnd, Object.keys(mapping));
    const files = shuffle(rnd, [
      ...olds.slice(0, 9),
      ...range(6).map((index) => `orphan_${index + 1}.bak`),
    ]);
    writeText(dir, "mapping.json", jsonText(mapping));
    writeText(dir, "files.txt", `${files.join("\n")}\n`);
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t16.inputs,
      outputs: t16.outputs,
      rules: [
        "`mapping.json` 是一个 JSON 对象：旧文件名 → 新文件名。`files.txt` 每行一个当前存在的文件名。",
        "`plan.tsv`：第一行表头 `old` 和 `new`（用制表符 Tab 分隔）；之后每行一个需要改名的文件：`旧文件名`、Tab、`新文件名`；只包含 files.txt 里出现、且 mapping.json 里有对应项的文件；按旧文件名排序。",
        "`unmapped.txt`：files.txt 里出现、但 mapping.json 里没有对应项的文件名，每行一个，按字典序。",
      ],
    }),
  solve: (dir) => {
    const expected = t16Expected(dir);
    writeText(dir, "plan.tsv", ["old\tnew", ...expected.plan].join("\n") + "\n");
    writeText(dir, "unmapped.txt", expected.unmapped.join("\n") + "\n");
  },
  check: (dir) => {
    const expected = t16Expected(dir);
    return allOf(
      checkRawLines(dir, "plan.tsv", ["old\tnew", ...expected.plan]),
      checkLines(dir, "unmapped.txt", expected.unmapped),
    );
  },
};

/* ---------------------------------- t17 ---------------------------------- */

const T17_GROUPS = [
  ["listen", "silent", "enlist"],
  ["earth", "heart"],
  ["stone", "notes", "onset"],
  ["elbow", "below"],
  ["cat", "act"],
  ["dusty", "study"],
  ["angle", "angel", "glean"],
];
const T17_SINGLES = ["river", "lamp", "chair", "desk", "pencil", "cloud", "brick", "sword"];

type AnagramResult = { groups: string[][]; singles: string[] };

function t17Expected(dir: string): AnagramResult {
  const excluded = new Set(fixtureLines(dir, "exclude.txt").map((word) => word.trim()));
  const remaining = fixtureLines(dir, "words.txt")
    .map((word) => word.trim())
    .filter((word) => word !== "" && !excluded.has(word));
  const byKey = new Map<string, string[]>();
  for (const word of remaining) {
    const key = [...word].toSorted().join("");
    const previous = byKey.get(key);
    if (previous === undefined) {
      byKey.set(key, [word]);
    } else {
      previous.push(word);
    }
  }
  const groups = [...byKey.values()]
    .filter((group) => group.length >= 2)
    .map((group) => [...group].toSorted())
    .toSorted((a, b) => (a[0] < b[0] ? -1 : 1));
  return {
    groups,
    singles: [...byKey.values()]
      .filter((group) => group.length === 1)
      .map((group) => group[0])
      .toSorted(),
  };
}

const t17: AbTask = {
  id: "t17",
  title: "Anagram groups with exclusions",
  inputs: ["words.txt", "exclude.txt"],
  outputs: ["anagrams.json", "singles.txt"],
  calls: "2 reads + 2 writes",
  build: (dir, rnd) => {
    const all = shuffle(rnd, [...T17_GROUPS.flat(), ...T17_SINGLES]);
    const excluded = [
      pick(rnd, ["earth", "elbow", "cat", "dusty"]),
      pick(rnd, ["listen", "stone", "angle"]),
      pick(rnd, T17_SINGLES),
    ];
    writeText(dir, "words.txt", `${all.join("\n")}\n`);
    writeText(dir, "exclude.txt", `${shuffle(rnd, excluded).join("\n")}\n`);
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t17.inputs,
      outputs: t17.outputs,
      rules: [
        "`words.txt` 每行一个单词；`exclude.txt` 每行一个要忽略的单词。",
        "变位词（anagram）指字母相同、顺序不同的单词。先从 words.txt 中去掉 exclude.txt 列出的单词，再对其余单词分组。",
        "`anagrams.json`：一个 JSON 数组的数组：每个子数组是一组变位词（至少两个单词），组内按字典序；子数组之间按各自第一个单词的字典序排列。",
        "`singles.txt`：去掉 exclude 后没有任何变位词伙伴的单词，每行一个，按字典序。",
      ],
    }),
  solve: (dir) => {
    const expected = t17Expected(dir);
    writeText(dir, "anagrams.json", jsonText(expected.groups));
    writeText(dir, "singles.txt", `${expected.singles.join("\n")}\n`);
  },
  check: (dir) => {
    const expected = t17Expected(dir);
    return allOf(
      checkJsonEquals(dir, "anagrams.json", expected.groups),
      checkLines(dir, "singles.txt", expected.singles),
    );
  },
};

/* ---------------------------------- t18 ---------------------------------- */

const T18_TYPES = ["click", "view", "purchase", "login", "logout", "scroll"];

function t18Expected(dir: string): { deduped: string[]; duplicates: string[] } {
  const seen = new Set<string>();
  const deduped: string[] = [];
  const counts = new Map<string, number>();
  for (const line of fixtureLines(dir, "events.jsonl")) {
    let id = "";
    try {
      const parsed = JSON.parse(line) as { id?: unknown };
      id = typeof parsed.id === "string" ? parsed.id : "";
    } catch {
      id = "";
    }
    const previous = counts.get(id);
    counts.set(id, previous === undefined ? 1 : previous + 1);
    if (!seen.has(id)) {
      seen.add(id);
      deduped.push(line);
    }
  }
  const duplicates = [...counts]
    .filter(([, count]) => count > 1)
    .map(([id]) => id)
    .toSorted();
  return { deduped, duplicates };
}

const t18: AbTask = {
  id: "t18",
  title: "Deduplicate an event log",
  inputs: ["events.jsonl"],
  outputs: ["deduped.jsonl", "duplicates.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const stamp = (): string =>
      `2026-04-${pad(intBetween(rnd, 1, 28))}T${pad(intBetween(rnd, 0, 23))}:${pad(intBetween(rnd, 0, 59))}:${pad(intBetween(rnd, 0, 59))}Z`;
    const base = range(18).map((index) => ({
      id: `E-${pad(index + 1)}`,
      type: pick(rnd, T18_TYPES),
      ts: stamp(),
    }));
    const repeats = shuffle(rnd, base)
      .slice(0, 7)
      .map((event) => ({ id: event.id, type: pick(rnd, T18_TYPES), ts: stamp() }));
    const lines = shuffle(rnd, [...base, ...repeats]).map((event) => JSON.stringify(event));
    writeText(dir, "events.jsonl", `${lines.join("\n")}\n`);
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t18.inputs,
      outputs: t18.outputs,
      rules: [
        "每行是一个 JSON 对象，字段 id、type、ts；有些 id 出现了多次。",
        "`deduped.jsonl`：每个 id 只保留第一次出现的那一行，行序与原文件相同；每行内容必须与原文件中的那一行完全一致（逐字符照抄，不要重新排版或调整空格）。",
        "`duplicates.txt`：出现次数大于 1 的 id，每行一个，按字典序。",
      ],
    }),
  solve: (dir) => {
    const expected = t18Expected(dir);
    writeText(dir, "deduped.jsonl", `${expected.deduped.join("\n")}\n`);
    writeText(dir, "duplicates.txt", `${expected.duplicates.join("\n")}\n`);
  },
  check: (dir) => {
    const expected = t18Expected(dir);
    return allOf(
      checkRawLines(dir, "deduped.jsonl", expected.deduped),
      checkLines(dir, "duplicates.txt", expected.duplicates),
    );
  },
};

/* ---------------------------------- t19 ---------------------------------- */

const T19_LEVELS: readonly ["DEBUG", "INFO", "WARN", "ERROR"] = ["DEBUG", "INFO", "WARN", "ERROR"];
/** The level is the uppercase word standing alone between spaces; the date and time in front of it are separate tokens. */
const T19_LEVEL = /(?:^|\s)(DEBUG|INFO|WARN|ERROR)(?=\s|$)/;

function t19Expected(dir: string): { counts: Record<string, number>; errors: string[] } {
  const lines = fixtureLines(dir, "app.log");
  const counts: Record<string, number> = {};
  for (const level of T19_LEVELS) {
    counts[level] = 0;
  }
  const errors: string[] = [];
  for (const line of lines) {
    const level = T19_LEVEL.exec(line)?.[1];
    if (level === undefined) {
      continue;
    }
    counts[level] += 1;
    if (level === "ERROR") {
      errors.push(line);
    }
  }
  return { counts, errors };
}

const t19: AbTask = {
  id: "t19",
  title: "Level counts and error lines from a log",
  inputs: ["app.log"],
  outputs: ["level_counts.json", "errors.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const levels = shuffle(rnd, [
      ...range(30).map(() => "INFO"),
      ...range(15).map(() => "DEBUG"),
      ...range(12).map(() => "WARN"),
      ...range(13).map(() => "ERROR"),
    ]);
    const lines = levels.map(
      (level) =>
        `2026-05-${pad(intBetween(rnd, 1, 28))} ${pad(intBetween(rnd, 0, 23))}:${pad(intBetween(rnd, 0, 59))}:${pad(intBetween(rnd, 0, 59))} ${level} [${pick(rnd, ["auth", "api", "db", "web", "worker"])}] message-${intBetween(rnd, 1000, 9999)}`,
    );
    writeText(dir, "app.log", `${lines.join("\n")}\n`);
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t19.inputs,
      outputs: t19.outputs,
      rules: [
        "每行格式：`时间 级别 [模块] 内容`，时间在前、以空格分隔；级别是 DEBUG、INFO、WARN、ERROR 之一。",
        "`level_counts.json`：一个 JSON 对象，键是这四个级别，值是行数；按键名字典序。",
        "`errors.txt`：所有 ERROR 级别的行，保持原顺序，内容原样照抄。",
      ],
    }),
  solve: (dir) => {
    const expected = t19Expected(dir);
    writeText(dir, "level_counts.json", jsonText(expected.counts));
    writeText(dir, "errors.txt", `${expected.errors.join("\n")}\n`);
  },
  check: (dir) => {
    const expected = t19Expected(dir);
    return allOf(
      checkJsonEquals(dir, "level_counts.json", expected.counts),
      checkRawLines(dir, "errors.txt", expected.errors),
    );
  },
};

export const MULTI_TASKS: readonly AbTask[] = [t13, t14, t15, t16, t17, t18, t19];

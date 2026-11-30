/**
 * Data tasks t01–t06: one or two input files, two deliverables each. The
 * prompt restricts the model to the read and write tools, so every input read
 * and every deliverable write is one tool call.
 */

import { intBetween, pick, range, shuffle, type Rnd } from "../rnd.js";
import { formatDecimals, parseCsv, readLines, readText, round, writeText } from "../task-fs.js";
import {
  checkJsonEquals,
  checkLines,
  checkNumber,
  checkSingleLine,
  closeTo,
  isPlainObject,
  jsonText,
  loadArray,
  loadRecord,
  readRecord,
} from "./check-helpers.js";
import { T04_NAMES, bump, pad, sum } from "./shared.js";
import { allOf, dataPrompt, fail, type AbTask } from "./types.js";

/* ---------------------------------- t01 ---------------------------------- */

type Item = { sku: string; qty: number; price: number };

function buildItems(rnd: Rnd): Item[] {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const items = range(14).map((index) => ({
      sku: `SKU-${103 + index * 7}`,
      qty: intBetween(rnd, 1, 20),
      price: intBetween(rnd, 50, 9999) / 100,
    }));
    const lineTotals = new Set(items.map((item) => formatDecimals(item.qty * item.price, 2)));
    if (lineTotals.size === items.length) {
      return items;
    }
  }
  throw new Error("t01: no fixture with a unique top line item in 100 attempts");
}

function loadItems(dir: string): Item[] {
  const { rows } = parseCsv(readText(dir, "items.csv"));
  return rows.map((row) => {
    const [sku, qty, price] = row;
    return { sku, qty: Number(qty), price: Number(price) };
  });
}

function t01Expected(dir: string): { total: number; topSku: string } {
  const lines = loadItems(dir).map((item) => ({ sku: item.sku, line: item.qty * item.price }));
  const top = lines.reduce((best, entry) => (entry.line > best.line ? entry : best), {
    sku: "",
    line: Number.NEGATIVE_INFINITY,
  });
  return { total: round(sum(lines.map((entry) => entry.line)), 2), topSku: top.sku };
}

const t01: AbTask = {
  id: "t01",
  title: "CSV total and top line item",
  inputs: ["items.csv"],
  outputs: ["total.txt", "top_sku.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const rows = buildItems(rnd).map(
      (item) => `${item.sku},${item.qty},${formatDecimals(item.price, 2)}`,
    );
    writeText(dir, "items.csv", ["sku,qty,unit_price", ...rows].join("\n") + "\n");
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t01.inputs,
      outputs: t01.outputs,
      rules: [
        "`total.txt`：所有行的 qty × unit_price 之和，保留两位小数（例如 `1234.56`），不要货币符号、千分位或任何说明文字。",
        "`top_sku.txt`：qty × unit_price 金额最大的那一行的 sku（只有这一个值）。",
      ],
    }),
  solve: (dir) => {
    const expected = t01Expected(dir);
    writeText(dir, "total.txt", `${formatDecimals(expected.total, 2)}\n`);
    writeText(dir, "top_sku.txt", `${expected.topSku}\n`);
  },
  check: (dir) => {
    const expected = t01Expected(dir);
    return allOf(
      checkNumber(dir, "total.txt", expected.total, 0.005),
      checkSingleLine(dir, "top_sku.txt", expected.topSku),
    );
  },
};

/* ---------------------------------- t02 ---------------------------------- */

const T02_REGIONS = ["east", "north", "south", "west", "central"] as const;
type Sale = { date: string; region: string; amount: number };

function addTo(total: number | undefined, value: number): number {
  return round((total === undefined ? 0 : total) + value, 2);
}

function sumByRegion(sales: readonly Sale[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const sale of sales) {
    totals.set(sale.region, addTo(totals.get(sale.region), sale.amount));
  }
  return totals;
}

function buildSales(rnd: Rnd): Sale[] {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const sales = range(48).map(() => ({
      date: `2026-03-${pad(intBetween(rnd, 1, 28))}`,
      region: pick(rnd, T02_REGIONS),
      amount: intBetween(rnd, 1000, 499999) / 100,
    }));
    const [best = 0, second = 0] = [...sumByRegion(sales).values()].toSorted((a, b) => b - a);
    if (best > second) {
      return sales;
    }
  }
  throw new Error("t02: no fixture with a unique best region in 100 attempts");
}

function loadSales(dir: string): Sale[] {
  const { rows } = parseCsv(readText(dir, "sales.csv"));
  return rows.map((row) => {
    const [date, region, amount] = row;
    return { date, region, amount: Number(amount) };
  });
}

function t02Expected(dir: string): { totals: Map<string, number>; best: string } {
  const totals = sumByRegion(loadSales(dir));
  const [[best]] = [...totals].toSorted((a, b) => b[1] - a[1]);
  return { totals, best };
}

const t02: AbTask = {
  id: "t02",
  title: "Sales total per region",
  inputs: ["sales.csv"],
  outputs: ["region_totals.json", "best_region.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const rows = buildSales(rnd).map(
      (sale) => `${sale.date},${sale.region},${formatDecimals(sale.amount, 2)}`,
    );
    writeText(dir, "sales.csv", ["date,region,amount", ...rows].join("\n") + "\n");
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t02.inputs,
      outputs: t02.outputs,
      rules: [
        "`region_totals.json`：一个 JSON 对象，键是 region，值是该 region 所有行 amount 的和（数字，保留两位小数）；按键名字典序排列。",
        "`best_region.txt`：amount 合计最大的 region（只有这一个值）。",
      ],
    }),
  solve: (dir) => {
    const expected = t02Expected(dir);
    const sorted = Object.fromEntries(
      [...expected.totals].toSorted(([a], [b]) => (a < b ? -1 : 1)),
    );
    writeText(dir, "region_totals.json", jsonText(sorted));
    writeText(dir, "best_region.txt", `${expected.best}\n`);
  },
  check: (dir) => {
    const expected = t02Expected(dir);
    const record = readRecord(dir, "region_totals.json");
    if (!record.ok) {
      return fail(record.reason);
    }
    const expectedKeys = [...expected.totals.keys()].toSorted();
    const actualKeys = Object.keys(record.value).toSorted();
    if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
      return fail(
        `region_totals.json keys: expected [${expectedKeys.join(", ")}], got [${actualKeys.join(", ")}]`,
      );
    }
    for (const key of expectedKeys) {
      const want = expected.totals.get(key);
      const got = record.value[key];
      if (typeof want !== "number" || typeof got !== "number" || !closeTo(got, want, 0.005)) {
        return fail(`region_totals.json[${key}]: expected ${String(want)}, got ${String(got)}`);
      }
    }
    return checkSingleLine(dir, "best_region.txt", expected.best);
  },
};

/* ---------------------------------- t03 ---------------------------------- */

function deepMerge(base: unknown, override: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override;
  }
  const merged: Record<string, unknown> = { ...base };
  for (const key of Object.keys(override)) {
    merged[key] = key in base ? deepMerge(base[key], override[key]) : override[key];
  }
  return merged;
}

function mergedFixture(dir: string): unknown {
  return deepMerge(loadRecord(dir, "base.json"), loadRecord(dir, "override.json"));
}

const t03: AbTask = {
  id: "t03",
  title: "Deep merge two JSON objects",
  inputs: ["base.json", "override.json"],
  outputs: ["merged.json"],
  calls: "2 reads + 1 write",
  build: (dir, rnd) => {
    const tlsEnabled = rnd() < 0.5;
    const base = {
      app: {
        name: "kaijibot",
        version: `${intBetween(rnd, 1, 4)}.${intBetween(rnd, 0, 9)}.${intBetween(rnd, 0, 9)}`,
        debug: rnd() < 0.5,
        limits: { rate: intBetween(rnd, 10, 99), burst: intBetween(rnd, 1, 20) },
      },
      server: {
        host: `10.0.${intBetween(rnd, 1, 254)}.${intBetween(rnd, 2, 250)}`,
        port: intBetween(rnd, 8000, 9998),
        tls: { enabled: tlsEnabled, cert: "/etc/ssl/certs/server.pem" },
      },
    };
    const override = {
      app: {
        version: `${intBetween(rnd, 5, 9)}.0.0`,
        limits: { burst: intBetween(rnd, 1, 20) },
        maintainer: "ops@example.com",
      },
      server: { tls: { enabled: !tlsEnabled } },
      extra: { note: "added by override", retries: intBetween(rnd, 0, 5) },
    };
    writeText(dir, "base.json", jsonText(base));
    writeText(dir, "override.json", jsonText(override));
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t03.inputs,
      outputs: t03.outputs,
      rules: [
        "把 `override.json` 合并到 `base.json` 上，结果写入 `merged.json`（一个 JSON 对象）。",
        "合并规则：同一个键在两边都是对象（不是数组）时递归合并；其它情况一律用 override 的值覆盖；只出现在一边的键原样保留。",
      ],
    }),
  solve: (dir) => {
    writeText(dir, "merged.json", jsonText(mergedFixture(dir)));
  },
  check: (dir) => checkJsonEquals(dir, "merged.json", mergedFixture(dir)),
};

/* ---------------------------------- t04 ---------------------------------- */

type Person = Record<string, unknown>;

const T04_DEFECTS: readonly ((person: Person) => void)[] = [
  (person) => {
    delete person.name;
  },
  (person) => {
    person.name = "   ";
  },
  (person) => {
    person.age = -3;
  },
  (person) => {
    person.age = 130;
  },
  (person) => {
    person.age = 27.5;
  },
  (person) => {
    person.email = "bob.example.com";
  },
  (person) => {
    person.email = "@example.com";
  },
  (person) => {
    person.email = "carla@";
  },
];

function personDefects(person: Person): string[] {
  const defects: string[] = [];
  const name = person.name;
  if (typeof name !== "string" || name.trim() === "") {
    defects.push("name");
  }
  const age = person.age;
  if (typeof age !== "number" || !Number.isInteger(age) || age < 0 || age > 120) {
    defects.push("age");
  }
  const email = person.email;
  if (typeof email !== "string") {
    defects.push("email");
  } else {
    const at = email.indexOf("@");
    if (at <= 0 || at !== email.lastIndexOf("@") || at === email.length - 1) {
      defects.push("email");
    }
  }
  return defects;
}

function loadPeople(dir: string): Person[] {
  return loadArray(dir, "records.json").map((entry) => (isPlainObject(entry) ? entry : {}));
}

function t04Expected(dir: string): { invalid: string[]; validCount: number } {
  const people = loadPeople(dir);
  const invalid = people.filter((person) => personDefects(person).length > 0);
  return {
    invalid: invalid.map((person) => String(person.id)).toSorted(),
    validCount: people.length - invalid.length,
  };
}

const t04: AbTask = {
  id: "t04",
  title: "Find invalid records",
  inputs: ["records.json"],
  outputs: ["invalid.json", "valid_count.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const people: Person[] = T04_NAMES.map((name, index) => ({
      id: `R-${String(index + 1).padStart(3, "0")}`,
      name,
      age: intBetween(rnd, 1, 110),
      email: `user${index + 1}@example.com`,
    }));
    const victims = shuffle(rnd, range(people.length)).slice(0, T04_DEFECTS.length);
    victims.forEach((victim, index) => {
      const person = people[victim];
      const defect = T04_DEFECTS[index];
      if (person && defect) {
        defect(person);
      }
    });
    writeText(dir, "records.json", jsonText(shuffle(rnd, people)));
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t04.inputs,
      outputs: t04.outputs,
      rules: [
        "一条记录有效需要同时满足：name 是去掉首尾空白后非空的字符串；age 是 0 到 120 之间（含）的整数；email 是字符串，含且只含一个 @，且 @ 前后都不为空。",
        "`invalid.json`：一个 JSON 字符串数组，按字典序列出所有无效记录的 id。",
        "`valid_count.txt`：有效记录的条数（一个整数）。",
      ],
    }),
  solve: (dir) => {
    const expected = t04Expected(dir);
    writeText(dir, "invalid.json", jsonText(expected.invalid));
    writeText(dir, "valid_count.txt", `${expected.validCount}\n`);
  },
  check: (dir) => {
    const expected = t04Expected(dir);
    return allOf(
      checkJsonEquals(dir, "invalid.json", expected.invalid),
      checkNumber(dir, "valid_count.txt", expected.validCount, 0),
    );
  },
};

/* ---------------------------------- t05 ---------------------------------- */

const T05_IPS = [
  "10.0.1.2",
  "10.0.1.9",
  "10.0.2.4",
  "10.0.2.17",
  "10.1.0.3",
  "10.1.0.8",
  "10.1.1.5",
  "192.168.1.6",
  "192.168.1.20",
];
const T05_COUNTS = [14, 11, 9, 6, 5, 4, 3, 2, 1];

function loadRequestCounts(dir: string): Map<string, number> {
  const counts = new Map<string, number>();
  const lines = readLines(dir, "access.log");
  if (!lines.ok) {
    return counts;
  }
  for (const line of lines.lines) {
    bump(counts, line.split(" ")[0]);
  }
  return counts;
}

function t05Expected(dir: string): { top: string[]; total: number } {
  const counts = loadRequestCounts(dir);
  const ranked = [...counts].toSorted((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return {
    top: ranked.slice(0, 3).map(([ip, count]) => `${ip} ${count}`),
    total: sum([...counts.values()]),
  };
}

const t05: AbTask = {
  id: "t05",
  title: "Top IPs in an access log",
  inputs: ["access.log"],
  outputs: ["top_ips.txt", "total_requests.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const ips = shuffle(rnd, T05_IPS);
    const lines: string[] = [];
    T05_COUNTS.forEach((count, index) => {
      for (let request = 0; request < count; request += 1) {
        const path = `/api/v${intBetween(rnd, 1, 3)}/items/${intBetween(rnd, 1, 999)}`;
        const status = pick(rnd, [200, 201, 204, 301, 404]);
        lines.push(`${ips[index]} ${path} ${status} ${intBetween(rnd, 120, 9000)}`);
      }
    });
    writeText(dir, "access.log", shuffle(rnd, lines).join("\n") + "\n");
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t05.inputs,
      outputs: t05.outputs,
      rules: [
        "每行格式：`IP 路径 状态码 字节数`，以空格分隔。",
        "`top_ips.txt`：按请求次数从多到少排前三名的 IP，每行 `IP 次数`（中间一个空格）；次数相同时 IP 字典序小的在前。",
        "`total_requests.txt`：日志总行数（一个整数）。",
      ],
    }),
  solve: (dir) => {
    const expected = t05Expected(dir);
    writeText(dir, "top_ips.txt", expected.top.join("\n") + "\n");
    writeText(dir, "total_requests.txt", `${expected.total}\n`);
  },
  check: (dir) => {
    const expected = t05Expected(dir);
    return allOf(
      checkLines(dir, "top_ips.txt", expected.top),
      checkNumber(dir, "total_requests.txt", expected.total, 0),
    );
  },
};

/* ---------------------------------- t06 ---------------------------------- */

const T06_WORDS = [
  "river",
  "lantern",
  "harbor",
  "meadow",
  "compass",
  "timber",
  "orchard",
  "beacon",
  "glacier",
  "saddle",
  "ember",
  "thicket",
  "quarry",
  "vellum",
];
const T06_COUNTS = [30, 26, 22, 19, 17, 14, 12, 10, 8, 6, 5, 5, 4, 3];

function loadWordCounts(dir: string): { counts: Map<string, number>; total: number } {
  const tokens = readText(dir, "article.txt")
    .split(/\s+/)
    .filter((token) => token !== "");
  const counts = new Map<string, number>();
  for (const token of tokens) {
    bump(counts, token);
  }
  return { counts, total: tokens.length };
}

function t06Expected(dir: string): { top: string[]; total: number } {
  const { counts, total } = loadWordCounts(dir);
  const ranked = [...counts].toSorted((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return { top: ranked.slice(0, 10).map(([word, count]) => `${word} ${count}`), total };
}

const t06: AbTask = {
  id: "t06",
  title: "Top words in an article",
  inputs: ["article.txt"],
  outputs: ["top_words.txt", "total_words.txt"],
  calls: "1 read + 2 writes",
  build: (dir, rnd) => {
    const words = shuffle(rnd, T06_WORDS);
    const tokens: string[] = [];
    T06_COUNTS.forEach((count, index) => {
      for (let occurrence = 0; occurrence < count; occurrence += 1) {
        tokens.push(words[index]);
      }
    });
    const shuffled = shuffle(rnd, tokens);
    const lines: string[] = [];
    for (let start = 0; start < shuffled.length; start += 35) {
      lines.push(shuffled.slice(start, start + 35).join(" "));
    }
    writeText(dir, "article.txt", lines.join("\n") + "\n");
  },
  prompt: (dir) =>
    dataPrompt({
      dir,
      inputs: t06.inputs,
      outputs: t06.outputs,
      rules: [
        "文件里只有小写英文单词和空白，按空白切分即为单词。",
        "`top_words.txt`：出现次数最多的 10 个单词，每行 `单词 次数`（中间一个空格），按次数从多到少排列；次数相同时单词字典序小的在前。",
        "`total_words.txt`：单词总数（一个整数）。",
      ],
    }),
  solve: (dir) => {
    const expected = t06Expected(dir);
    writeText(dir, "top_words.txt", expected.top.join("\n") + "\n");
    writeText(dir, "total_words.txt", `${expected.total}\n`);
  },
  check: (dir) => {
    const expected = t06Expected(dir);
    return allOf(
      checkLines(dir, "top_words.txt", expected.top),
      checkNumber(dir, "total_words.txt", expected.total, 0),
    );
  },
};

export const DATA_TASKS_A: readonly AbTask[] = [t01, t02, t03, t04, t05, t06];

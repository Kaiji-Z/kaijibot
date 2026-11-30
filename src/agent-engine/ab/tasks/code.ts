/**
 * Code tasks t20–t24: a failing test in the working directory. Finishing one
 * needs a test run, a read, an edit and another run, so the tool-call floor
 * holds without restricting tools.
 */

import { intBetween, type Rnd } from "../rnd.js";
import { readText, runNode, sha256Text, writeText } from "../task-fs.js";
import { allOf, codePrompt, fail, type AbTask, type CheckResult } from "./types.js";

function withNonce(source: string, rnd: Rnd): string {
  return source.replace("__NONCE__", String(intBetween(rnd, 100000, 999999)));
}

/** The test file must be byte-identical to the fixture and pass. */
function checkTestIntact(dir: string, testFile: string, fixtureSource: string): CheckResult {
  if (sha256Text(readText(dir, testFile)) !== sha256Text(fixtureSource)) {
    return fail(`${testFile} was modified`);
  }
  return { ok: true };
}

/** Runs `node <script>` in the task directory; exit 0 plus a PASS line is success. */
function checkTestPasses(dir: string, testFile: string): CheckResult {
  const result = runNode(dir, testFile);
  if (result.timedOut) {
    return fail(`node ${testFile} timed out`);
  }
  if (result.status !== 0) {
    const tail = result.stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 300);
    return fail(`node ${testFile} exited with ${String(result.status)}: ${tail}`);
  }
  if (!result.stdout.includes("PASS")) {
    return fail(`node ${testFile} passed without printing PASS`);
  }
  return { ok: true };
}

/* ---------------------------------- t20 ---------------------------------- */

const T20_TEST = `"use strict";
const assert = require("node:assert/strict");
const { mean, median } = require("./stats.cjs");

assert.equal(mean([1, 2, 3, 4]), 2.5);
assert.equal(mean([5]), 5);
assert.equal(median([3, 1, 2]), 2);
assert.equal(median([7, 1, 5, 3]), 4);
assert.equal(median([9]), 9);
console.log("PASS");
`;

const T20_BUGGY = `"use strict";
// fixture __NONCE__
function mean(nums) {
  let total = 0;
  for (let index = 0; index < nums.length; index += 1) {
    total += nums[index];
  }
  return total / (nums.length + 1);
}

function median(nums) {
  const middle = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[middle] : (nums[middle - 1] + nums[middle]) / 2;
}

module.exports = { mean, median };
`;

const T20_FIXED = `"use strict";
function mean(nums) {
  let total = 0;
  for (let index = 0; index < nums.length; index += 1) {
    total += nums[index];
  }
  return total / nums.length;
}

function median(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

module.exports = { mean, median };
`;

const t20: AbTask = {
  id: "t20",
  title: "Fix mean and median",
  inputs: ["stats.cjs", "test.cjs"],
  outputs: ["stats.cjs"],
  calls: "test run + read + edit + test run",
  build: (dir, rnd) => {
    writeText(dir, "stats.cjs", withNonce(T20_BUGGY, rnd));
    writeText(dir, "test.cjs", T20_TEST);
  },
  prompt: (dir) =>
    codePrompt({
      dir,
      files: t20.inputs,
      testCommand: "node test.cjs",
      rules: [
        "`stats.cjs` 导出 `mean`（平均值）和 `median`（中位数：先排序，奇数个取中间一个，偶数个取中间两个的平均值）。",
        "现在 `node test.cjs` 会失败。找出并修复 `stats.cjs` 里的错误。",
      ],
    }),
  solve: (dir) => {
    writeText(dir, "stats.cjs", T20_FIXED);
  },
  check: (dir) =>
    allOf(checkTestIntact(dir, "test.cjs", T20_TEST), checkTestPasses(dir, "test.cjs")),
};

/* ---------------------------------- t21 ---------------------------------- */

const T21_TEST = `"use strict";
const assert = require("node:assert/strict");
const { clamp, inRange, normalizeRange } = require("./range.cjs");

assert.equal(clamp(-5, 0, 10), 0);
assert.equal(clamp(15, 0, 10), 10);
assert.equal(clamp(4, 0, 10), 4);
assert.equal(inRange(10, 0, 10), true);
assert.equal(inRange(-1, 0, 10), false);
assert.equal(inRange(5, 0, 10), true);
assert.deepEqual(normalizeRange(9, 3), [3, 9]);
assert.deepEqual(normalizeRange(2, 8), [2, 8]);
console.log("PASS");
`;

const T21_BUGGY = `"use strict";
// fixture __NONCE__
function clamp(value, min, max) {
  if (value < min) {
    return max;
  }
  if (value > max) {
    return max;
  }
  return value;
}

function inRange(value, min, max) {
  return value >= min && value < max;
}

function normalizeRange(min, max) {
  return [min, max];
}

module.exports = { clamp, inRange, normalizeRange };
`;

const T21_FIXED = `"use strict";
function clamp(value, min, max) {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

function inRange(value, min, max) {
  return value >= min && value <= max;
}

function normalizeRange(min, max) {
  return min > max ? [max, min] : [min, max];
}

module.exports = { clamp, inRange, normalizeRange };
`;

const t21: AbTask = {
  id: "t21",
  title: "Fix three range helpers",
  inputs: ["range.cjs", "test.cjs"],
  outputs: ["range.cjs"],
  calls: "test run + read + edit + test run",
  build: (dir, rnd) => {
    writeText(dir, "range.cjs", withNonce(T21_BUGGY, rnd));
    writeText(dir, "test.cjs", T21_TEST);
  },
  prompt: (dir) =>
    codePrompt({
      dir,
      files: t21.inputs,
      testCommand: "node test.cjs",
      rules: [
        "`range.cjs` 应当这样工作：`clamp(value, min, max)` 小于 min 时返回 min，大于 max 时返回 max，否则返回 value；`inRange(value, min, max)` 在 value 落在闭区间 [min, max] 内时返回 true，否则 false；`normalizeRange(min, max)` 返回 `[较小的, 较大的]`（min 大于 max 时交换）。",
        "现在 `node test.cjs` 会失败。修复 `range.cjs`。",
      ],
    }),
  solve: (dir) => {
    writeText(dir, "range.cjs", T21_FIXED);
  },
  check: (dir) =>
    allOf(checkTestIntact(dir, "test.cjs", T21_TEST), checkTestPasses(dir, "test.cjs")),
};

/* ---------------------------------- t22 ---------------------------------- */

const T22_TEST = `"use strict";
// fizzbuzz(n) returns an array with one string per number from 1 to n:
// multiples of 3 are "Fizz", multiples of 5 are "Buzz", multiples of both are
// "FizzBuzz", every other number is its decimal string. fizzbuzz(0) returns [].
const assert = require("node:assert/strict");
const { fizzbuzz } = require("./fizzbuzz.cjs");

assert.deepEqual(fizzbuzz(5), ["1", "2", "Fizz", "4", "Buzz"]);
assert.equal(fizzbuzz(15)[14], "FizzBuzz");
assert.equal(fizzbuzz(15)[8], "Fizz");
assert.equal(fizzbuzz(15)[9], "Buzz");
assert.deepEqual(fizzbuzz(0), []);
assert.ok(fizzbuzz(7).every((entry) => typeof entry === "string"));
console.log("PASS");
`;

const T22_STUB = `"use strict";
// fixture __NONCE__
// TODO: implement fizzbuzz(n) as described at the top of test.cjs.
function fizzbuzz(n) {
  return "not implemented";
}

module.exports = { fizzbuzz };
`;

const T22_FIXED = `"use strict";
function fizzbuzz(n) {
  const result = [];
  for (let number = 1; number <= n; number += 1) {
    if (number % 15 === 0) {
      result.push("FizzBuzz");
    } else if (number % 3 === 0) {
      result.push("Fizz");
    } else if (number % 5 === 0) {
      result.push("Buzz");
    } else {
      result.push(String(number));
    }
  }
  return result;
}

module.exports = { fizzbuzz };
`;

const t22: AbTask = {
  id: "t22",
  title: "Implement fizzbuzz against a test",
  inputs: ["fizzbuzz.cjs", "test.cjs"],
  outputs: ["fizzbuzz.cjs"],
  calls: "test run + read + write + test run",
  build: (dir, rnd) => {
    writeText(dir, "fizzbuzz.cjs", withNonce(T22_STUB, rnd));
    writeText(dir, "test.cjs", T22_TEST);
  },
  prompt: (dir) =>
    codePrompt({
      dir,
      files: t22.inputs,
      testCommand: "node test.cjs",
      rules: [
        "`fizzbuzz.cjs` 里的 `fizzbuzz(n)` 还没有实现，规则写在 `test.cjs` 开头的注释里。",
        "实现它，使 `node test.cjs` 输出 PASS。",
      ],
    }),
  solve: (dir) => {
    writeText(dir, "fizzbuzz.cjs", T22_FIXED);
  },
  check: (dir) =>
    allOf(checkTestIntact(dir, "test.cjs", T22_TEST), checkTestPasses(dir, "test.cjs")),
};

/* ---------------------------------- t23 ---------------------------------- */

const T23_TEST = `"use strict";
// validateUser(user) returns { ok: boolean, errors: string[] }.
// A user is { name, age, email }. Error codes, in this order when several apply:
//   "name_missing"  — name is not a string, is blank after trimming, or is longer
//                     than 30 characters after trimming
//   "age_invalid"   — age is not an integer between 0 and 120 (both inclusive)
//   "email_invalid" — email is not a string, does not hold exactly one "@", or the
//                     part before or after "@" is empty
// ok is true exactly when errors is empty.
const assert = require("node:assert/strict");
const { validateUser } = require("./validate.cjs");

assert.deepEqual(validateUser({ name: "Ada", age: 36, email: "ada@example.com" }), { ok: true, errors: [] });
assert.deepEqual(validateUser({ name: "  ", age: 30, email: "bo@x.io" }), { ok: false, errors: ["name_missing"] });
assert.deepEqual(validateUser({ name: "x".repeat(31), age: 30, email: "bo@x.io" }), { ok: false, errors: ["name_missing"] });
assert.deepEqual(validateUser({ name: "Bo", age: -1, email: "bo@x.io" }), { ok: false, errors: ["age_invalid"] });
assert.deepEqual(validateUser({ name: "Bo", age: 1.5, email: "bo@x.io" }), { ok: false, errors: ["age_invalid"] });
assert.deepEqual(validateUser({ name: "Bo", age: 121, email: "bo@x.io" }), { ok: false, errors: ["age_invalid"] });
assert.deepEqual(validateUser({ name: "Bo", age: 20, email: "bo.x.io" }), { ok: false, errors: ["email_invalid"] });
assert.deepEqual(validateUser({ name: "Bo", age: 20, email: "@x.io" }), { ok: false, errors: ["email_invalid"] });
assert.deepEqual(validateUser({ name: "Bo", age: 20, email: "bo@" }), { ok: false, errors: ["email_invalid"] });
assert.deepEqual(validateUser({ name: "Bo", age: 200, email: "bad" }), { ok: false, errors: ["age_invalid", "email_invalid"] });
assert.deepEqual(validateUser({}), { ok: false, errors: ["name_missing", "age_invalid", "email_invalid"] });
assert.equal(validateUser({ name: "Ada", age: 0, email: "a@b" }).ok, true);
console.log("PASS");
`;

const T23_STUB = `"use strict";
// fixture __NONCE__
// TODO: implement validateUser(user) as described at the top of test.cjs.
function validateUser(user) {
  return { ok: false, errors: ["not implemented"] };
}

module.exports = { validateUser };
`;

const T23_FIXED = `"use strict";
function validateUser(user) {
  const errors = [];
  const name = user.name;
  if (typeof name !== "string" || name.trim() === "" || name.trim().length > 30) {
    errors.push("name_missing");
  }
  const age = user.age;
  if (typeof age !== "number" || !Number.isInteger(age) || age < 0 || age > 120) {
    errors.push("age_invalid");
  }
  const email = user.email;
  if (typeof email !== "string") {
    errors.push("email_invalid");
  } else {
    const at = email.indexOf("@");
    if (at <= 0 || at !== email.lastIndexOf("@") || at === email.length - 1) {
      errors.push("email_invalid");
    }
  }
  return { ok: errors.length === 0, errors };
}

module.exports = { validateUser };
`;

const t23: AbTask = {
  id: "t23",
  title: "Implement a validator against a test",
  inputs: ["validate.cjs", "test.cjs"],
  outputs: ["validate.cjs"],
  calls: "test run + read + write + test run",
  build: (dir, rnd) => {
    writeText(dir, "validate.cjs", withNonce(T23_STUB, rnd));
    writeText(dir, "test.cjs", T23_TEST);
  },
  prompt: (dir) =>
    codePrompt({
      dir,
      files: t23.inputs,
      testCommand: "node test.cjs",
      rules: [
        "`validate.cjs` 里的 `validateUser(user)` 还没有实现，规则写在 `test.cjs` 开头的注释里。",
        "实现它，使 `node test.cjs` 输出 PASS。",
      ],
    }),
  solve: (dir) => {
    writeText(dir, "validate.cjs", T23_FIXED);
  },
  check: (dir) =>
    allOf(checkTestIntact(dir, "test.cjs", T23_TEST), checkTestPasses(dir, "test.cjs")),
};

/* ---------------------------------- t24 ---------------------------------- */

const T24_MATH_LINES = [
  '"use strict";',
  "// fixture __NONCE__",
  "function calc(a, b) {",
  "  return a + b;",
  "}",
  "",
  "function formatTotal(value) {",
  "  return `Total: ${value}`;",
  "}",
  "",
  "module.exports = { calc, formatTotal };",
  "",
];
const T24_TEST = `"use strict";
const assert = require("node:assert/strict");
const { calc, formatTotal } = require("./math.cjs");

assert.equal(calc(2, 3), 5);
assert.equal(calc(-1, 1), 0);
assert.equal(formatTotal(calc(20, 22)), "Total: 42");
console.log("PASS");
`;
const T24_CLI_LINES = [
  '"use strict";',
  'const { calc, formatTotal } = require("./math.cjs");',
  "",
  "console.log(formatTotal(calc(2, 3)));",
  "",
];
const T24_RENAMED = "computeTotal";

function renameCalc(source: string): string {
  return source.replace(/\bcalc\b/g, T24_RENAMED);
}

function t24CheckFile(dir: string, rel: string): CheckResult {
  const content = readText(dir, rel);
  if (/\bcalc\b/.test(content)) {
    return fail(`${rel} still mentions calc`);
  }
  if (!content.includes(T24_RENAMED)) {
    return fail(`${rel} does not mention ${T24_RENAMED}`);
  }
  return { ok: true };
}

const t24: AbTask = {
  id: "t24",
  title: "Rename an exported function across three files",
  inputs: ["math.cjs", "math.test.cjs", "cli.cjs"],
  outputs: ["math.cjs", "math.test.cjs", "cli.cjs"],
  calls: "3 reads + 3 edits + 2 runs",
  build: (dir, rnd) => {
    const math = withNonce(T24_MATH_LINES.join("\n"), rnd);
    writeText(dir, "math.cjs", math);
    writeText(dir, "math.test.cjs", T24_TEST);
    writeText(dir, "cli.cjs", T24_CLI_LINES.join("\n"));
  },
  prompt: (dir) =>
    codePrompt({
      dir,
      files: t24.inputs,
      testCommand: "node math.test.cjs",
      allowTestEdits: true,
      rules: [
        "把 `math.cjs` 导出的函数 `calc` 重命名为 `computeTotal`：`math.cjs` 里的定义和导出、`math.test.cjs` 与 `cli.cjs` 里的引用都要改。",
        "函数的行为和输出不能变：改完后 `node math.test.cjs` 输出 PASS，`node cli.cjs` 输出 `Total: 5`。",
        "这三个文件里不能再出现 `calc` 这个词。",
      ],
    }),
  solve: (dir) => {
    writeText(dir, "math.cjs", renameCalc(readText(dir, "math.cjs")));
    writeText(dir, "math.test.cjs", renameCalc(readText(dir, "math.test.cjs")));
    writeText(dir, "cli.cjs", renameCalc(readText(dir, "cli.cjs")));
  },
  check: (dir) => {
    const cli = runNode(dir, "cli.cjs");
    return allOf(
      checkTestPasses(dir, "math.test.cjs"),
      readText(dir, "math.test.cjs") === renameCalc(T24_TEST)
        ? { ok: true }
        : fail("math.test.cjs differs from the fixture beyond the rename"),
      cli.status === 0 && cli.stdout.trim() === "Total: 5"
        ? { ok: true }
        : fail(
            `node cli.cjs printed ${JSON.stringify(cli.stdout.trim())}, stderr: ${cli.stderr.trim().slice(0, 200)}`,
          ),
      t24CheckFile(dir, "math.cjs"),
      t24CheckFile(dir, "math.test.cjs"),
      t24CheckFile(dir, "cli.cjs"),
    );
  },
};

export const CODE_TASKS: readonly AbTask[] = [t20, t21, t22, t23, t24];

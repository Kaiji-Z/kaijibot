import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isRateLimitText,
  P5_RATIO_LIMIT,
  quantile,
  renderMarkdown,
  summarize,
  type RoundRow,
} from "./ab/analyze.js";
import { appendNoProxy, gatewayEnv } from "./ab/gateway.js";
import { createRnd } from "./ab/rnd.js";
import {
  LIFECYCLE_END_GRACE_MS,
  LIFECYCLE_ERROR_GRACE_MS,
  RunTracker,
  readLifecycle,
  type TrackerClock,
} from "./ab/run-tracker.js";
import { sanitizeConfig } from "./ab/setup.js";
import { DATA_TASKS_A } from "./ab/tasks/data-a.js";
import { DATA_TASKS_B } from "./ab/tasks/data-b.js";
import { AB_TASKS, findTask, isRoundSuccess, MIN_TOOL_CALLS } from "./ab/tasks/index.js";
import { MULTI_TASKS } from "./ab/tasks/multi.js";
import {
  lastAssistantText,
  readTranscriptStats,
  resolveSessionTranscript,
} from "./ab/transcript.js";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaijibot-ab-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Every file under a fixture directory with its bytes, keyed by relative path. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string, prefix: string): void => {
    for (const entry of fs
      .readdirSync(current, { withFileTypes: true })
      .toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(path.join(current, entry.name), rel);
      } else {
        out[rel] = fs.readFileSync(path.join(current, entry.name)).toString("base64");
      }
    }
  };
  walk(dir, "");
  return out;
}

const FILE_TASKS = [...DATA_TASKS_A, ...DATA_TASKS_B, ...MULTI_TASKS];

describe("agent loop A/B task set", () => {
  it("has at least twenty tasks with unique ids", () => {
    expect(AB_TASKS.length).toBeGreaterThanOrEqual(20);
    expect(new Set(AB_TASKS.map((task) => task.id)).size).toBe(AB_TASKS.length);
    for (const task of AB_TASKS) {
      expect(task.title).not.toBe("");
      expect(task.calls).not.toBe("");
    }
  });

  it("file tasks need one read per input and one write per output, at least three calls in all", () => {
    for (const task of FILE_TASKS) {
      expect(task.inputs.length + task.outputs.length, task.id).toBeGreaterThanOrEqual(
        MIN_TOOL_CALLS,
      );
    }
  });

  it("file-task prompts name the working directory and every input and output file", () => {
    for (const task of FILE_TASKS) {
      const prompt = task.prompt("/tmp/ab-work");
      expect(prompt).toContain("/tmp/ab-work");
      for (const file of [...task.inputs, ...task.outputs]) {
        expect(prompt, `${task.id} ${file}`).toContain(file);
      }
    }
  });

  it("builds the same bytes for the same seed and different bytes for another seed", () => {
    for (const task of AB_TASKS) {
      const same = tempDir();
      const again = tempDir();
      const other = tempDir();
      task.build(same, createRnd(11));
      task.build(again, createRnd(11));
      task.build(other, createRnd(12));
      expect(snapshot(again), task.id).toEqual(snapshot(same));
      expect(snapshot(other), task.id).not.toEqual(snapshot(same));
    }
  });

  for (const task of AB_TASKS) {
    it(`${task.id} ${task.title}: the check fails on the untouched fixture and passes after the reference solution`, () => {
      for (const seed of [1, 7, 42]) {
        const dir = tempDir();
        task.build(dir, createRnd(seed));
        const before = task.check(dir);
        expect(before.ok, `${task.id} seed ${String(seed)} must fail before solving`).toBe(false);
        task.solve(dir);
        const after = task.check(dir);
        expect(
          after.ok,
          `${task.id} seed ${String(seed)}: ${after.ok ? "" : after.reasons.join("; ")}`,
        ).toBe(true);
      }
    });
  }

  it("reference solutions are informative: no output file is empty", () => {
    // A reference that counts nothing passes its own check (t19 once did); an empty expected output would too.
    for (const task of AB_TASKS) {
      for (const seed of [1, 7, 42]) {
        const dir = tempDir();
        task.build(dir, createRnd(seed));
        task.solve(dir);
        for (const file of task.outputs) {
          const content = fs.readFileSync(path.join(dir, file), "utf8");
          expect(content.trim(), `${task.id} seed ${String(seed)} ${file}`).not.toBe("");
        }
      }
    }
  });

  it("t19's reference counts what an independent count of the log finds", () => {
    // The log line is `date time LEVEL [module] message`; a token offset once made the reference count zero.
    const task = findTask("t19");
    for (const seed of [1, 7, 42, 2026]) {
      const dir = tempDir();
      task.build(dir, createRnd(seed));
      const lines = fs
        .readFileSync(path.join(dir, "app.log"), "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "");
      const counts: Record<string, number> = { DEBUG: 0, ERROR: 0, INFO: 0, WARN: 0 };
      const errors: string[] = [];
      for (const line of lines) {
        const level = line.split(/\s+/).find((token) => token in counts);
        if (level === undefined) {
          continue;
        }
        counts[level] += 1;
        if (level === "ERROR") {
          errors.push(line);
        }
      }
      const counted = Object.values(counts).reduce((total, count) => total + count, 0);
      expect(counted, `seed ${String(seed)}: every line has a level`).toBe(lines.length);
      expect(counts.ERROR, `seed ${String(seed)}`).toBeGreaterThan(0);
      // Written as a model would write them, the independent results must pass the check.
      fs.writeFileSync(path.join(dir, "level_counts.json"), `${JSON.stringify(counts, null, 2)}\n`);
      fs.writeFileSync(path.join(dir, "errors.txt"), `${errors.join("\n")}\n`);
      expect(task.check(dir), `seed ${String(seed)}`).toEqual({ ok: true });
    }
  });

  it("counts a round as success when the deliverables pass, however many calls it took", () => {
    expect(isRoundSuccess({ checksOk: true })).toBe(true);
    expect(isRoundSuccess({ checksOk: false })).toBe(false);
    // Fewer calls than the task was built for are reported, not failed.
    const summary = summarize([row("pi", 1, { toolCalls: 2 }), row("native", 1)]);
    expect(summary.engines.pi.successes).toBe(1);
    expect(summary.engines.pi.roundsUnderMinCalls).toBe(1);
    expect(summary.p2.pass).toBe(true);
  });
});

describe("agent loop A/B config sanitization", () => {
  const realStateDir = "/home/someone/.kaijibot";
  const production = {
    gateway: {
      mode: "local",
      port: 18789,
      bind: "loopback",
      auth: { mode: "token", token: "production-token" },
      tailscale: { mode: "off" },
    },
    agents: {
      defaults: {
        workspace: "~/.kaijibot/workspace",
        model: { primary: "zai/glm-5.3-flash" },
        heartbeat: {},
      },
      list: [{ id: "testagent", workspace: "~/.kaijibot/workspace-testagent" }],
    },
    channels: { feishu: { enabled: true, appId: "cli_x" }, wechat: { enabled: true } },
    cognitive: { tasks: { enabled: true } },
    cron: { store: `${realStateDir}/cron/jobs.json` },
    tools: { profile: "full" },
  };

  it("moves every state path into the copy and switches off what reaches the outside", () => {
    const original = JSON.parse(JSON.stringify(production));
    const result = sanitizeConfig(production, {
      engine: "pi",
      port: 18795,
      token: "fresh-token",
      homeDir: "/tmp/kb-ab/state-pi",
      realStateDir,
    });
    const out = result.config;
    expect(production).toEqual(original);
    expect(out.channels).toEqual({
      feishu: { enabled: false, appId: "cli_x" },
      wechat: { enabled: false },
    });
    expect(out.cognitive).toEqual({
      tasks: { enabled: false },
      enabled: false,
      proactive: { enabled: false },
    });
    expect(out.cron).toEqual({
      enabled: false,
      store: "/tmp/kb-ab/state-pi/.kaijibot/cron/jobs.json",
    });
    expect(out.logging).toEqual({ file: "/tmp/kb-ab/state-pi/.kaijibot/logs/gateway-ab.log" });
    expect(out.gateway).toMatchObject({
      port: 18795,
      bind: "loopback",
      auth: { mode: "token", token: "fresh-token" },
    });
    expect(out.agents).toMatchObject({
      defaults: {
        workspace: "/tmp/kb-ab/state-pi/.kaijibot/workspace",
        heartbeat: { every: "0m" },
        model: { primary: "zai/glm-5.3-flash" },
      },
      list: [{ id: "testagent", workspace: "/tmp/kb-ab/state-pi/.kaijibot/workspace-testagent" }],
    });
    expect(out.agents).toMatchObject({ defaults: { nativeLoop: false } });
    expect(result.changes.join("\n")).not.toContain("production-token");
    expect(result.changes.join("\n")).not.toContain("fresh-token");
  });

  it("names the loop of each copy: true on the native copy, false on the pi copy", () => {
    const params = {
      port: 18796,
      token: "fresh-token",
      homeDir: "/tmp/kb-ab/state-native",
      realStateDir,
    };
    const native = sanitizeConfig(production, { ...params, engine: "native" }).config;
    expect(native.agents).toMatchObject({ defaults: { nativeLoop: true } });
    const flagged = {
      ...production,
      agents: {
        ...production.agents,
        defaults: { ...production.agents.defaults, nativeLoop: true },
      },
    };
    const pi = sanitizeConfig(flagged, {
      ...params,
      engine: "pi",
      port: 18795,
      homeDir: "/tmp/kb-ab/state-pi",
    }).config;
    expect(pi.agents).toMatchObject({ defaults: { nativeLoop: false } });
  });
});

function row(
  engine: RoundRow["engine"],
  round: number,
  overrides: Partial<RoundRow> = {},
): RoundRow {
  return {
    runId: "ab-test",
    round,
    taskId: `t${String(round).padStart(2, "0")}`,
    engine,
    position: 1,
    attempt: 1,
    sessionKey: "",
    wallMs: 10_000,
    runMs: 9_000,
    toolCalls: 3,
    toolErrors: 0,
    checksOk: true,
    reasons: [],
    success: true,
    error: null,
    load1: 1,
    quiet: true,
    finalText: "done",
    ...overrides,
  };
}

describe("agent loop A/B analysis", () => {
  it("uses nearest-rank quantiles", () => {
    const values = Array.from({ length: 24 }, (_, index) => index + 1);
    expect(quantile(values, 0.5)).toBe(12);
    expect(quantile(values, 0.9)).toBe(22);
    expect(quantile([7], 0.9)).toBe(7);
    expect(quantile([], 0.9)).toBeNull();
  });

  it("passes both criteria when the engines behave the same", () => {
    const rows = [
      row("pi", 1),
      row("native", 1),
      row("pi", 2, { wallMs: 20_000 }),
      row("native", 2, { wallMs: 20_000 }),
    ];
    const summary = summarize(rows);
    expect(summary.p2).toEqual({ piRate: 1, nativeRate: 1, pass: true });
    expect(summary.p5.wallMedianRatio).toBe(1);
    expect(summary.p5.wallP90Ratio).toBe(1);
    expect(summary.p5.runMedianRatio).toBe(1);
    expect(summary.p5.pass).toBe(true);
  });

  it("fails P5 when the native median runs past 1.10 of pi", () => {
    const limit = P5_RATIO_LIMIT * 10_000;
    const even = summarize([
      row("pi", 1),
      row("native", 1, { wallMs: Math.floor(limit) }),
      row("pi", 2),
      row("native", 2, { wallMs: Math.floor(limit) }),
    ]);
    expect(even.p5.wallMedianRatio).toBeLessThanOrEqual(P5_RATIO_LIMIT);
    expect(even.p5.pass).toBe(true);
    const slower = summarize([
      row("pi", 1),
      row("native", 1, { wallMs: Math.ceil(limit) + 1 }),
      row("pi", 2),
      row("native", 2, { wallMs: Math.ceil(limit) + 1 }),
    ]);
    expect(slower.p5.pass).toBe(false);
  });

  it("fails P2 when native completes fewer rounds", () => {
    const summary = summarize([
      row("pi", 1),
      row("native", 1),
      row("pi", 2),
      row("native", 2, {
        checksOk: false,
        success: false,
        reasons: ["total.txt: expected 1, got 2"],
      }),
    ]);
    expect(summary.p2).toEqual({ piRate: 1, nativeRate: 0.5, pass: false });
  });

  it("keeps errored turns out of the latency population and counts them as failures", () => {
    const summary = summarize([
      row("pi", 1),
      row("native", 1),
      row("pi", 2, { wallMs: null, success: false, error: "timeout after 600s" }),
      row("native", 2, { wallMs: 5_000 }),
    ]);
    expect(summary.engines.pi.errored).toBe(1);
    expect(summary.engines.pi.successes).toBe(1);
    expect(summary.engines.pi.wall?.n).toBe(1);
    // n = 2: the nearest-rank median is the smaller of the two values.
    expect(summary.engines.native.wall?.median).toBe(5000);
    expect(summary.p2.pass).toBe(true);
  });

  it("applies the same latency population to the gateway's run duration", () => {
    // A turn that failed fast inside the gateway still logs a short run duration; it must not pull the median down.
    const summary = summarize([
      row("pi", 1),
      row("native", 1),
      row("pi", 2, {
        wallMs: 38_000,
        runMs: 38_000,
        success: false,
        error: "network connection error. (no terminal chat event)",
      }),
      row("native", 2, { wallMs: 5_000, runMs: 5_000 }),
    ]);
    expect(summary.engines.pi.run).toEqual({ n: 1, median: 9000, p90: 9000, min: 9000, max: 9000 });
    expect(summary.engines.native.run).toEqual({
      n: 2,
      median: 5000,
      p90: 9000,
      min: 5000,
      max: 9000,
    });
    expect(summary.p5.runMedianRatio).toBeCloseTo(5000 / 9000, 10);
  });

  it("reports rounds that finished with fewer than three tool calls", () => {
    const summary = summarize([
      row("pi", 1, { toolCalls: 1, success: false }),
      row("native", 1, { toolCalls: 1, success: false }),
    ]);
    expect(summary.engines.pi.roundsUnderMinCalls).toBe(1);
    expect(summary.p2.pass).toBe(true);
  });

  it("separates the model's response time from the rest of a turn and pairs the rounds", () => {
    const rows = [
      row("pi", 1, {
        requests: 3,
        responseMs: 9_000,
        toolMs: 1_500,
        steps: 2,
        stepGapMs: 4,
        timeline: {
          sentAt: 100_000,
          runStartAt: 100_300,
          runDoneAt: null,
          userAt: 100_350,
          firstRequestAt: 100_600,
          lastEntryAt: 109_200,
        },
      }),
      row("native", 1, {
        requests: 2,
        responseMs: 16_000,
        wallMs: 18_000,
        toolMs: 700,
        steps: 1,
        stepGapMs: 3,
      }),
      row("pi", 2, {
        requests: 4,
        responseMs: 8_000,
        wallMs: 12_000,
        toolMs: 500,
        steps: 3,
        stepGapMs: 9,
        timeline: {
          sentAt: 200_000,
          runStartAt: 200_500,
          runDoneAt: 211_900,
          userAt: 200_550,
          firstRequestAt: 200_900,
          lastEntryAt: 211_000,
        },
      }),
      row("native", 2, {
        requests: 4,
        responseMs: 9_000,
        wallMs: 10_000,
        toolMs: 1_100,
        steps: 3,
        stepGapMs: 6,
      }),
      row("pi", 3, { wallMs: null, success: false, error: "timeout after 600s" }),
      // A row from a run recorded before the tool and loop times existed.
      row("native", 3, { requests: 4, responseMs: 9_000, wallMs: 10_000 }),
    ];
    const summary = summarize(rows);
    // pi: 9000 / 3 and 8000 / 4; native has a third timed round (pi's round 3 errored).
    expect(summary.engines.pi.responsePerRequest).toEqual({
      n: 2,
      median: 2000,
      p90: 3000,
      min: 2000,
      max: 3000,
    });
    expect(summary.engines.native.responsePerRequest).toEqual({
      n: 3,
      median: 2250,
      p90: 8000,
      min: 2250,
      max: 8000,
    });
    expect(summary.engines.pi.outsideResponse).toEqual({
      n: 2,
      median: 1000,
      p90: 4000,
      min: 1000,
      max: 4000,
    });
    // The tools and the loop are timed on their own: a turn's tool time, and the loop's mean per step.
    expect(summary.engines.pi.toolTime).toEqual({
      n: 2,
      median: 500,
      p90: 1500,
      min: 500,
      max: 1500,
    });
    expect(summary.engines.native.toolTime).toEqual({
      n: 2,
      median: 700,
      p90: 1100,
      min: 700,
      max: 1100,
    });
    expect(summary.engines.pi.stepGap).toEqual({ n: 2, median: 2, p90: 3, min: 2, max: 3 });
    expect(summary.engines.native.stepGap).toEqual({ n: 2, median: 2, p90: 3, min: 2, max: 3 });
    // Round 3 is left out: pi did not finish it. Round 1: 18000 / 10000; round 2: 10000 / 12000.
    expect(summary.paired.rounds).toBe(2);
    expect(summary.paired.nativeFaster).toBe(1);
    expect(summary.paired.wallRatioMedian).toBeCloseTo(10_000 / 12_000, 10);
    // The timeline places the rest: round 1 ends at 110000, round 2 at 212000. native recorded none.
    expect(summary.engines.pi.timeline).toEqual({
      beforeRun: { n: 2, median: 300, p90: 500, min: 300, max: 500 },
      startToFirstRequest: { n: 2, median: 300, p90: 400, min: 300, max: 400 },
      afterLastEntry: { n: 2, median: 800, p90: 1000, min: 800, max: 1000 },
    });
    expect(summary.engines.native.timeline).toEqual({
      beforeRun: null,
      startToFirstRequest: null,
      afterLastEntry: null,
    });
    const text = renderMarkdown({ rows, summary: summarize(rows), titles: new Map() });
    expect(text).toContain("Model response time per request");
    expect(text).toContain("Tool execution time per turn");
    expect(text).toContain("Loop time per step");
    expect(text).toContain("| 700ms / 1.10s (n=2) |");
    expect(text).toContain("Paired rounds: native's wall-clock the lower one");
    expect(text).toContain("| 1 of 2 |");
  });

  it("recognizes the model API's rate limit", () => {
    expect(isRateLimitText("HTTP 429 Too Many Requests")).toBe(true);
    expect(isRateLimitText("code 1302: rate limit exceeded")).toBe(true);
    expect(isRateLimitText("timeout after 600s")).toBe(false);
  });

  it("renders one line per round", () => {
    const rows = [
      row("pi", 1),
      row("native", 1, { toolCalls: 4 }),
      row("pi", 2, { wallMs: null, success: false, error: "HTTP 429" }),
      row("native", 2),
    ];
    const text = renderMarkdown({ rows, summary: summarize(rows), titles: new Map() });
    expect(text).toContain("| 1 | t01");
    expect(text).toContain("| 2 | t02");
    expect(text).toContain("error (HTTP 429)");
    // native passed both rounds, pi one: P2 passes because native is not behind pi.
    expect(text).toContain("Verdict: P2 PASS, P5 PASS");
  });
});

describe("agent loop A/B transcript accounting", () => {
  function writeSession(dir: string): string {
    const sessionsDir = path.join(dir, "agents", "main", "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const file = path.join(sessionsDir, "s1.jsonl");
    // Timestamps as the engines write them: an entry's is an ISO string for when it was written, a message's
    // is epoch milliseconds for when it was created. An assistant message is created when its request starts
    // and written when its answer is complete; a tool result is written when its tool has run.
    const iso = (ms: number): string => new Date(ms).toISOString();
    const lines = [
      { type: "session", version: 3, timestamp: iso(1_000) },
      {
        type: "message",
        timestamp: iso(2_000),
        message: { role: "user", timestamp: 2_000, content: [{ type: "text", text: "go" }] },
      },
      {
        type: "message",
        timestamp: iso(7_010),
        message: {
          role: "assistant",
          timestamp: 2_010,
          content: [
            { type: "toolCall", id: "c1", name: "read" },
            { type: "toolCall", id: "c2", name: "write" },
          ],
        },
      },
      {
        type: "message",
        timestamp: iso(9_000),
        message: {
          role: "toolResult",
          toolCallId: "c1",
          toolName: "read",
          isError: false,
          timestamp: 9_000,
        },
      },
      {
        type: "message",
        timestamp: iso(9_400),
        message: {
          role: "toolResult",
          toolCallId: "c2",
          toolName: "write",
          isError: true,
          timestamp: 9_400,
        },
      },
      {
        type: "message",
        timestamp: iso(16_401),
        message: { role: "assistant", timestamp: 9_401, content: [{ type: "text", text: "done" }] },
      },
      {
        type: "custom",
        timestamp: iso(16_500),
        data: { customType: "kaijibot:bootstrap-context" },
      },
    ];
    fs.writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    fs.writeFileSync(
      path.join(sessionsDir, "sessions.json"),
      JSON.stringify({
        "agent:main:ab-1": { sessionId: "s1", sessionFile: "s1.jsonl" },
        other: { key: "agent:main:ab-2", sessionFile: "missing.jsonl" },
      }),
    );
    return file;
  }

  it("counts tool results, failed tools, requests, and the time of each request, its tools and the loop", () => {
    const dir = tempDir();
    const file = writeSession(dir);
    expect(readTranscriptStats(file)).toEqual({
      toolResults: 2,
      toolErrors: 1,
      toolCallItems: 2,
      requests: 2,
      // (7010 − 2010) for the first request, to its answer written; (16401 − 9401) for the final one.
      responseMs: 12_000,
      // The first request's tools, to the last one written: 9400 − 7010. The final request called none.
      toolMs: 2_390,
      // One request followed a tool result, 1 ms after it.
      steps: 1,
      stepGapMs: 1,
      // The closing entry is the last one: 16500 − 2000.
      spanMs: 14_500,
      userAt: 2_000,
      firstRequestAt: 2_010,
      lastEntryAt: 16_500,
    });
    expect(lastAssistantText(file)).toBe("done");
  });

  it("adds no answer time for a request whose start was not recorded", () => {
    const dir = tempDir();
    const file = writeSession(dir);
    const lines = fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .slice(0, 2);
    lines.push(
      JSON.stringify({
        type: "message",
        timestamp: new Date(2_500).toISOString(),
        message: { role: "assistant", content: [] },
      }),
      JSON.stringify({
        type: "message",
        timestamp: new Date(2_600).toISOString(),
        message: { role: "assistant", timestamp: 2_400, content: [] },
      }),
    );
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
    const stats = readTranscriptStats(file);
    expect(stats.requests).toBe(2);
    // Only the second request has both a start (2400) and an answer (2600); the first adds nothing.
    expect(stats.responseMs).toBe(200);
    // Neither request followed a tool result, so neither is a step.
    expect(stats.steps).toBe(0);
    expect(stats.stepGapMs).toBe(0);
    expect(stats.toolMs).toBe(0);
  });

  it("resolves the transcript through the session store and returns null when it is gone", () => {
    const dir = tempDir();
    const file = writeSession(dir);
    const sessionsDir = path.join(dir, "agents", "main", "sessions");
    expect(resolveSessionTranscript({ sessionsDir, sessionKey: "agent:main:ab-1" })).toBe(file);
    expect(resolveSessionTranscript({ sessionsDir, sessionKey: "agent:main:ab-2" })).toBeNull();
    expect(resolveSessionTranscript({ sessionsDir, sessionKey: "agent:main:ab-9" })).toBeNull();
  });
});

/** A clock whose timers only fire when the test advances time. */
function manualClock(): {
  clock: TrackerClock<{ at: number; run: () => void }>;
  advance: (ms: number) => void;
} {
  let now = 1000;
  const timers: { at: number; run: () => void }[] = [];
  const clock: TrackerClock<{ at: number; run: () => void }> = {
    setTimer: (run, ms) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      const index = timers.indexOf(timer);
      if (index >= 0) {
        timers.splice(index, 1);
      }
    },
    now: () => now,
  };
  return {
    clock,
    advance: (ms) => {
      now += ms;
      for (const timer of timers.splice(0)) {
        if (timer.at <= now) {
          timer.run();
        } else {
          timers.push(timer);
        }
      }
    },
  };
}

const lifecycle = (phase: string, error?: string): unknown => ({
  stream: "lifecycle",
  data: { phase, ...(error === undefined ? {} : { error }) },
});

describe("agent loop A/B run end", () => {
  it("reads the phase only from lifecycle events", () => {
    expect(readLifecycle(lifecycle("error", "boom"))).toEqual({ phase: "error", error: "boom" });
    expect(readLifecycle({ stream: "lifecycle", data: { phase: "end" } })).toEqual({
      phase: "end",
      error: undefined,
    });
    expect(readLifecycle({ stream: "error", data: { reason: "seq gap" } })).toBeNull();
    expect(readLifecycle({ stream: "lifecycle", data: {} })).toBeNull();
    expect(readLifecycle("text")).toBeNull();
  });

  it("ends a run at once on its final chat event", async () => {
    const time = manualClock();
    const tracker = new RunTracker(time.clock);
    const end = tracker.open("run-1", 600_000);
    time.advance(4000);
    expect(tracker.onChat("run-1", { state: "delta", message: "do" })).toBe(false);
    expect(tracker.onChat("run-1", { state: "final", message: { role: "assistant" } })).toBe(true);
    expect(tracker.has("run-1")).toBe(false);
    expect(await end).toEqual({ state: "final", message: { role: "assistant" }, wallMs: 4000 });
    // The timer of the finished run is gone: advancing far past the turn timeout changes nothing.
    time.advance(700_000);
  });

  it("ends a run as an error when the lifecycle reports an error and nothing follows", async () => {
    const time = manualClock();
    const tracker = new RunTracker(time.clock);
    const end = tracker.open("run-1", 600_000);
    time.advance(1000);
    expect(tracker.onLifecycle("run-1", lifecycle("start"))).toBe(true);
    time.advance(2000);
    expect(tracker.onLifecycle("run-1", lifecycle("error", "network connection error."))).toBe(
      true,
    );
    time.advance(LIFECYCLE_ERROR_GRACE_MS - 1);
    expect(tracker.has("run-1")).toBe(true);
    time.advance(1);
    expect(await end).toEqual({
      state: "error",
      errorMessage: "network connection error. (no terminal chat event)",
      wallMs: 3000 + LIFECYCLE_ERROR_GRACE_MS,
    });
  });

  it("lets the runner retry after a lifecycle error", async () => {
    const time = manualClock();
    const tracker = new RunTracker(time.clock);
    const end = tracker.open("run-1", 600_000);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      time.advance(9000);
      tracker.onLifecycle("run-1", lifecycle("error", "overloaded"));
      time.advance(500);
      tracker.onLifecycle("run-1", lifecycle("start"));
    }
    time.advance(LIFECYCLE_ERROR_GRACE_MS * 2);
    expect(tracker.has("run-1")).toBe(true);
    time.advance(500);
    tracker.onChat("run-1", { state: "final", message: undefined });
    expect((await end).state).toBe("final");
  });

  it("treats a lifecycle end without a chat event as a final reply", async () => {
    const time = manualClock();
    const tracker = new RunTracker(time.clock);
    const end = tracker.open("run-1", 600_000);
    tracker.onLifecycle("run-1", lifecycle("end"));
    time.advance(LIFECYCLE_END_GRACE_MS);
    expect(await end).toEqual({
      state: "final",
      message: undefined,
      wallMs: LIFECYCLE_END_GRACE_MS,
    });
  });

  it("times out a run that reports nothing, a second after its turn timeout", async () => {
    const time = manualClock();
    const tracker = new RunTracker(time.clock);
    const end = tracker.open("run-1", 600_000);
    expect(tracker.onLifecycle("other-run", lifecycle("error"))).toBe(false);
    expect(tracker.onChat("other-run", { state: "error", errorMessage: "x" })).toBe(false);
    time.advance(600_000);
    expect(tracker.has("run-1")).toBe(true);
    time.advance(1000);
    expect(await end).toEqual({ state: "timeout", wallMs: 601_000 });
  });

  it("ends a run at once on a chat error event", async () => {
    const time = manualClock();
    const tracker = new RunTracker(time.clock);
    const end = tracker.open("run-1", 600_000);
    time.advance(2500);
    tracker.onChat("run-1", { state: "error" });
    expect(await end).toEqual({ state: "error", errorMessage: "unknown error", wallMs: 2500 });
  });
});

describe("agent loop A/B gateway environment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("adds direct hosts to both NO_PROXY spellings without losing or repeating an entry", () => {
    const env: NodeJS.ProcessEnv = { NO_PROXY: "a.internal, *.local", no_proxy: "b.internal" };
    appendNoProxy(env, ["api.z.ai", "a.internal"]);
    expect(env.NO_PROXY).toBe("a.internal,*.local,b.internal,api.z.ai");
    expect(env.no_proxy).toBe(env.NO_PROXY);
    const bare: NodeJS.ProcessEnv = {};
    appendNoProxy(bare, ["api.z.ai"]);
    expect(bare).toEqual({ NO_PROXY: "api.z.ai", no_proxy: "api.z.ai" });
  });

  it("keeps the proxy variables, carves the direct hosts out and pins everything else to the copy", () => {
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:7897");
    vi.stubEnv("NO_PROXY", "localhost");
    // The machine's own list must not leak into the expectation.
    vi.stubEnv("no_proxy", "");
    const env = gatewayEnv(
      { engine: "native", port: 18796, homeDir: "/tmp/kb-ab/state-native" },
      "ab-token",
      ["api.z.ai"],
    );
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:7897");
    expect(env.NO_PROXY).toBe("localhost,api.z.ai");
    expect(env.no_proxy).toBe("localhost,api.z.ai");
    expect(env.KAIJIBOT_STATE_DIR).toBe("/tmp/kb-ab/state-native/.kaijibot");
    expect(env.KAIJIBOT_CONFIG_PATH).toBe("/tmp/kb-ab/state-native/.kaijibot/kaijibot.json");
    expect(env.KAIJIBOT_GATEWAY_TOKEN).toBe("ab-token");
    expect(env.KAIJIBOT_SKIP_CHANNELS).toBe("1");
    expect(env.KAIJIBOT_SKIP_CRON).toBe("1");
    expect(env.KAIJIBOT_DISABLE_BONJOUR).toBe("1");
    expect(env.VITEST).toBeUndefined();
  });

  it("leaves NO_PROXY alone when no direct host is named", () => {
    vi.stubEnv("NO_PROXY", "localhost");
    const env = gatewayEnv(
      { engine: "pi", port: 18795, homeDir: "/tmp/kb-ab/state-pi" },
      "ab-token",
    );
    expect(env.NO_PROXY).toBe("localhost");
  });
});

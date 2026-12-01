/**
 * A/B driver. Run with bun from the repo root after `pnpm build`:
 *
 *   AB_GATEWAY_TOKEN="$(openssl rand -hex 24)" bun src/agent-engine/ab/run.ts all
 *
 * `all` copies the state directory twice, starts both isolated gateways from
 * the built dist, proves isolation, plays one warm-up turn per gateway, plays
 * the rounds (pi and native alternate, one real model call at a time), stops
 * the gateways, proves isolation again and writes the summary. `report`
 * rebuilds the summary from the recorded rounds; `clean` removes the two
 * copies and keeps the results.
 *
 * The token comes from the environment and is never printed. API keys are
 * whatever the copied state already holds; this file never reads them.
 */

import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isRateLimitText,
  renderMarkdown,
  summarize,
  type RoundRow,
  type Summary,
} from "./analyze.js";
import { ENGINES, type Engine } from "./engines.js";
import {
  connectGateway,
  startGateway,
  stateDirOf,
  workspaceOf,
  type AbGateway,
  type GatewayConnection,
} from "./gateway.js";
import { assertIsolated, countInFile, countNamedUnder, type IsolationReport } from "./isolation.js";
import { createRnd } from "./rnd.js";
import { DEFAULT_AB_ROOT, pinProcessStateDir, setupCopies, specFor } from "./setup.js";
import { AB_TASKS, isRoundSuccess, type AbTask, type CheckResult } from "./tasks/index.js";
import { lastAssistantText, readTranscriptStats, resolveSessionTranscript } from "./transcript.js";

const TURN_TIMEOUT_MS = 600_000;
const MAX_ATTEMPTS = 3;
const RATE_LIMIT_WAITS_MS = [60_000, 120_000];
const QUIET_LOAD = 5;
const QUIET_WAIT_MAX_MS = 10 * 60_000;
/**
 * Production's ports: gateway 18789, bridge 18790, browser control 18791 and
 * the CDP range that starts nine above it. The A/B ports (18795, 18796) lie
 * between those groups and are not production's.
 */
const FORBIDDEN_PORTS = [
  18789,
  18790,
  18791,
  ...Array.from({ length: 100 }, (_, index) => 18800 + index),
];
const PROBE_PROMPT = "请只回复一个词：pong";
const RESULT_LIMIT_CHARS = 200;
/** Comma-separated host names that reach the model API without the proxy. */
const DIRECT_HOSTS_ENV = "AB_DIRECT_MODEL_HOSTS";
const TRACE_TAIL = 8;

type Command = "setup" | "all" | "report" | "clean";

type Args = { command: Command; root: string; fresh: boolean; rounds: number };

type RunState = {
  runId: string;
  createdAt: string;
  repoRoot: string;
  head: string;
  distMtime: string;
  realStateDir: string;
  model: string;
  nativeLoop: Partial<Record<Engine, boolean>>;
  network: { proxyVariables: string[]; directHosts: string[] };
  setupChanges: Partial<Record<Engine, string[]>>;
  isolation: { before: IsolationReport | null; after: IsolationReport | null };
};

function log(line: string): void {
  process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function load1(): number {
  const first = fs.readFileSync("/proc/loadavg", "utf8").split(" ")[0];
  return Number(first);
}

/** `AB_DIRECT_MODEL_HOSTS=api.z.ai,…`: names only, so nothing but a host can be carved out. */
function readDirectHosts(): string[] {
  const raw = process.env[DIRECT_HOSTS_ENV];
  if (raw === undefined) {
    return [];
  }
  const hosts = raw
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host !== "");
  const invalid = hosts.find((host) => !/^[A-Za-z0-9.-]+$/.test(host));
  if (invalid !== undefined) {
    throw new Error(`${DIRECT_HOSTS_ENV} takes comma-separated host names; got "${invalid}"`);
  }
  return hosts;
}

/** Names of the proxy variables the gateways inherit; values are never read here. */
function proxyVariableNames(): string[] {
  return Object.keys(process.env)
    .filter((key) => /^(http|https|no|all)_proxy$/i.test(key))
    .toSorted();
}

function networkLine(network: RunState["network"]): string {
  const kept =
    network.proxyVariables.length === 0
      ? "no proxy variables set"
      : `proxy variables kept (${network.proxyVariables.join(", ")})`;
  const carved =
    network.directHosts.length === 0
      ? "model traffic uses the inherited environment"
      : `model traffic to ${network.directHosts.join(", ")} goes direct (NO_PROXY carve-out)`;
  return `${kept}; ${carved}`;
}

/** Secrets never reach the results: query-string credentials are masked and text is cut. */
function scrub(text: string): string {
  return text
    .replace(/([?&](?:key|api_key|token|secret)=)[^&\s]+/gi, "$1<masked>")
    .replace(/\bou_[A-Za-z0-9]{6,}/g, "ou_<masked>")
    .slice(0, RESULT_LIMIT_CHARS);
}

function textOfMessage(message: unknown): string {
  if (message === null || typeof message !== "object") {
    return "";
  }
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return "";
  }
  return scrub(
    content
      .filter(
        (item): item is { type: string; text?: unknown } =>
          typeof item === "object" && item !== null,
      )
      .filter((item) => item.type === "text" && typeof item.text === "string")
      .map((item) => String(item.text))
      .join("\n")
      .trim(),
  );
}

function readPath(snapshot: unknown, dotted: string): unknown {
  let node = snapshot;
  for (const key of dotted.split(".")) {
    if (node === null || typeof node !== "object") {
      return undefined;
    }
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(`${name} must be set`);
  }
  return value;
}

function parseArgs(argv: readonly string[]): Args {
  const commands: readonly Command[] = ["setup", "all", "report", "clean"];
  const command = argv[0];
  if (command === undefined || !commands.includes(command as Command)) {
    throw new Error(
      `usage: run.ts <setup|all|report|clean> [--root <dir>] [--fresh] [--rounds <n>]`,
    );
  }
  let root = DEFAULT_AB_ROOT;
  let fresh = false;
  let rounds = AB_TASKS.length;
  for (let index = 1; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === "--root" && value !== undefined) {
      root = path.resolve(value);
      index += 1;
    } else if (flag === "--fresh") {
      fresh = true;
    } else if (flag === "--rounds" && value !== undefined) {
      rounds = Number(value);
      index += 1;
    } else {
      throw new Error(`unknown or incomplete argument ${flag ?? ""}`);
    }
  }
  if (!Number.isInteger(rounds) || rounds < 1) {
    throw new Error("--rounds must be a positive integer");
  }
  return { command: command as Command, root, fresh, rounds };
}

function rowsPath(root: string): string {
  return path.join(root, "rounds.jsonl");
}

function statePath(root: string): string {
  return path.join(root, "run.json");
}

function loadRows(root: string): RoundRow[] {
  const file = rowsPath(root);
  if (!fs.existsSync(file)) {
    return [];
  }
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as RoundRow);
}

function loadRunState(root: string): RunState | null {
  const file = statePath(root);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as RunState) : null;
}

function saveRunState(root: string, state: RunState): void {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(statePath(root), `${JSON.stringify(state, null, 2)}\n`);
}

function seedFor(runId: string, round: number, taskId: string): number {
  return createHash("sha256")
    .update(`${runId}:${String(round)}:${taskId}`)
    .digest()
    .readUInt32BE(0);
}

function safeCheck(task: AbTask, dir: string): CheckResult {
  try {
    return task.check(dir);
  } catch (error) {
    return { ok: false, reasons: [`check threw: ${String(error)}`] };
  }
}

/** Waits for an idle machine; returns whether it got quiet within the budget. */
async function waitQuiet(): Promise<boolean> {
  const deadline = Date.now() + QUIET_WAIT_MAX_MS;
  while (load1() > QUIET_LOAD && Date.now() < deadline) {
    await sleep(15_000);
  }
  return load1() <= QUIET_LOAD;
}

type TurnParams = {
  gateway: AbGateway;
  connection: GatewayConnection;
  runId: string;
  round: number;
  task: AbTask | null;
  position: number;
  attempt: number;
  quiet: boolean;
};

/** One user turn on one gateway, plus everything the results row needs. */
async function playTurn(params: TurnParams): Promise<RoundRow> {
  const { gateway, connection, task } = params;
  const spec = gateway.spec;
  const fixtureDir =
    task === null
      ? null
      : path.join(
          workspaceOf(spec),
          "ab",
          params.runId,
          `r${String(params.round).padStart(2, "0")}-${task.id}-${spec.engine}`,
        );
  if (task !== null && fixtureDir !== null) {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
    fs.mkdirSync(fixtureDir, { recursive: true });
    task.build(fixtureDir, createRnd(seedFor(params.runId, params.round, task.id)));
  }
  const sessionKey = [
    "agent:main",
    `${params.runId}${task === null ? "-probe" : `-r${String(params.round)}-${task.id}`}-${spec.engine}`,
    params.attempt > 1 ? `a${String(params.attempt)}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(":");
  const prompt = task !== null && fixtureDir !== null ? task.prompt(fixtureDir) : PROBE_PROMPT;
  const load = load1();
  const {
    runId: chatRunId,
    end,
    events,
    sentAt,
  } = await connection.chatSend({
    sessionKey,
    message: prompt,
    timeoutMs: TURN_TIMEOUT_MS,
  });
  const outcome = await end;
  await sleep(1500);
  const transcript = resolveSessionTranscript({
    sessionsDir: path.join(stateDirOf(spec), "agents", "main", "sessions"),
    sessionKey,
  });
  const stats = transcript === null ? null : readTranscriptStats(transcript);
  const toolCalls = stats === null ? 0 : stats.toolResults;
  const check =
    task !== null && fixtureDir !== null ? safeCheck(task, fixtureDir) : { ok: true, reasons: [] };
  const checksOk = check.ok;
  const runMs = gateway.runDurationMs(chatRunId);
  return {
    runId: params.runId,
    round: params.round,
    taskId: task === null ? "probe" : task.id,
    engine: spec.engine,
    position: params.position,
    attempt: params.attempt,
    sessionKey,
    wallMs: outcome.state === "timeout" ? null : outcome.wallMs,
    runMs,
    toolCalls,
    toolErrors: stats === null ? 0 : stats.toolErrors,
    checksOk,
    reasons: check.ok ? [] : check.reasons.map(scrub),
    success: outcome.state === "final" && isRoundSuccess({ checksOk }),
    error:
      outcome.state === "final"
        ? null
        : outcome.state === "timeout"
          ? `timeout after ${String(TURN_TIMEOUT_MS / 1000)}s`
          : scrub(outcome.errorMessage),
    load1: load,
    quiet: params.quiet,
    finalText:
      outcome.state === "final"
        ? textOfMessage(outcome.message) ||
          (transcript === null ? "" : scrub(lastAssistantText(transcript)))
        : "",
    ...(outcome.state === "final" ? {} : { trace: events }),
    requests: stats === null ? 0 : stats.requests,
    responseMs: stats === null ? 0 : stats.responseMs,
    toolMs: stats === null ? 0 : stats.toolMs,
    steps: stats === null ? 0 : stats.steps,
    stepGapMs: stats === null ? 0 : stats.stepGapMs,
    spanMs: stats === null ? null : stats.spanMs,
    timeline: {
      sentAt,
      runStartAt: gateway.runLineAt(chatRunId, "start"),
      runDoneAt: gateway.runLineAt(chatRunId, "done"),
      userAt: stats === null ? null : stats.userAt,
      firstRequestAt: stats === null ? null : stats.firstRequestAt,
      lastEntryAt: stats === null ? null : stats.lastEntryAt,
    },
  };
}

/** A round retries only on the model API's rate limit, after a wait, never in parallel. */
async function playRound(base: Omit<TurnParams, "attempt">): Promise<RoundRow> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const row = await playTurn({ ...base, attempt });
    const wait = RATE_LIMIT_WAITS_MS[attempt - 1];
    if (row.error !== null && isRateLimitText(row.error) && wait !== undefined) {
      log(
        `rate limit on ${row.engine} round ${String(row.round)}; waiting ${String(Math.round(wait / 1000))}s before retry ${String(attempt + 1)}`,
      );
      await sleep(wait);
      continue;
    }
    return row;
  }
  throw new Error("unreachable: the last attempt always returns");
}

/** The end of a failed turn's event trace, so a hang can be read from the log. */
function traceText(row: RoundRow): string {
  if (row.trace === undefined) {
    return "";
  }
  return row.trace.slice(-TRACE_TAIL).join(" → ");
}

function rowLine(row: RoundRow): string {
  const parts = [
    `round ${String(row.round).padStart(2)}`,
    row.taskId,
    row.engine.padEnd(7),
    row.error === null ? (row.success ? "ok  " : "fail") : "error",
    `${String(row.toolCalls).padStart(2)} calls`,
    `${String(row.requests ?? 0).padStart(2)} requests`,
    row.wallMs === null ? "wall -" : `wall ${(row.wallMs / 1000).toFixed(1)}s`,
    row.runMs === null ? "run -" : `run ${(row.runMs / 1000).toFixed(1)}s`,
    `load ${row.load1.toFixed(2)}`,
  ];
  if (row.error !== null) {
    parts.push(`| ${row.error} | ${traceText(row)}`);
  } else if (!row.success) {
    parts.push(`| ${row.reasons.join("; ")}`);
  }
  return parts.join(" · ");
}

function checkIsolation(gateways: readonly AbGateway[], realStateDir: string): IsolationReport {
  const report = assertIsolated({
    gateways: gateways.map((gateway) => ({ name: gateway.spec.engine, pid: gateway.pid })),
    realStateDir,
    forbiddenPorts: FORBIDDEN_PORTS,
  });
  for (const [name, ports] of Object.entries(report.ports)) {
    log(
      `isolation: ${name} listens on ${ports.join(", ")}; holds nothing open under the real state directory`,
    );
  }
  return report;
}

async function runAll(args: Args): Promise<void> {
  const token = requireEnv("AB_GATEWAY_TOKEN");
  const realHome = requireEnv("HOME");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const realStateDir = path.join(realHome, ".kaijibot");
  const network = { proxyVariables: proxyVariableNames(), directHosts: readDirectHosts() };
  let runState = loadRunState(args.root);
  if (runState === null || args.fresh) {
    const distEntry = path.join(repoRoot, "dist", "entry.js");
    if (!fs.existsSync(distEntry)) {
      throw new Error(`${distEntry} is missing; run pnpm build first`);
    }
    const created = new Date().toISOString();
    const runId = `ab-${created.slice(0, 10).replaceAll("-", "")}-${created.slice(11, 16).replaceAll(":", "")}`;
    runState = {
      runId,
      createdAt: created,
      repoRoot,
      head: execSync("git rev-parse --short=10 HEAD", { cwd: repoRoot, encoding: "utf8" }).trim(),
      distMtime: fs.statSync(distEntry).mtime.toISOString(),
      realStateDir,
      model: "",
      nativeLoop: {},
      network,
      setupChanges: {},
      isolation: { before: null, after: null },
    };
    saveRunState(args.root, runState);
  }
  const state = runState;
  // A run started before the network was recorded keeps the environment it was resumed with.
  if (state.network === undefined) {
    state.network = network;
  }
  log(networkLine(state.network));
  if (args.fresh && fs.existsSync(rowsPath(args.root))) {
    fs.rmSync(rowsPath(args.root));
  }
  if (!fs.existsSync(path.join(specFor(args.root, "pi").homeDir, ".kaijibot", "kaijibot.json"))) {
    log("copying the state directory twice");
    state.setupChanges = {};
    for (const report of setupCopies({
      root: args.root,
      realStateDir,
      realHome,
      token,
      fresh: args.fresh,
    })) {
      state.setupChanges[report.engine] = report.changes;
      log(
        `copy ${report.engine}: ${String(report.seconds)}s, ${String(report.changes.length)} config changes`,
      );
    }
    saveRunState(args.root, state);
  }
  const gateways: AbGateway[] = [];
  const connections = new Map<Engine, GatewayConnection>();
  try {
    for (const engine of ENGINES) {
      const spec = specFor(args.root, engine);
      log(`starting the ${engine} gateway on port ${String(spec.port)}`);
      gateways.push(
        await startGateway({
          repoRoot,
          spec,
          token,
          timeoutMs: 240_000,
          directHosts: state.network.directHosts,
        }),
      );
    }
    state.isolation.before = checkIsolation(gateways, realStateDir);
    saveRunState(args.root, state);
    for (const gateway of gateways) {
      // The client stores the device token this gateway issues: into that gateway's copy, not the real directory.
      const unpinStateDir = pinProcessStateDir(stateDirOf(gateway.spec));
      let connection: GatewayConnection;
      try {
        connection = await connectGateway({
          port: gateway.spec.port,
          token,
          timeoutMs: 30_000,
        });
      } finally {
        unpinStateDir();
      }
      connections.set(gateway.spec.engine, connection);
      // config.get answers with a ConfigFileSnapshot; `config` is the validated on-disk config.
      const snapshot = await connection.request<unknown>("config.get", {}, 30_000);
      const loop = readPath(snapshot, "config.agents.defaults.nativeLoop");
      state.nativeLoop[gateway.spec.engine] = loop === true;
      const model = readPath(snapshot, "config.agents.defaults.model.primary");
      if (typeof model === "string" && state.model === "") {
        state.model = model;
      }
      log(`${gateway.spec.engine} gateway reports agents.defaults.nativeLoop = ${String(loop)}`);
    }
    saveRunState(args.root, state);

    for (const gateway of gateways) {
      const connection = connections.get(gateway.spec.engine);
      if (connection === undefined) {
        throw new Error(`no connection to the ${gateway.spec.engine} gateway`);
      }
      const probe = await playTurn({
        gateway,
        connection,
        runId: state.runId,
        round: 0,
        task: null,
        position: 1,
        attempt: 1,
        quiet: true,
      });
      log(
        `probe ${gateway.spec.engine}: ${probe.error === null ? "final" : "error"} in ${probe.wallMs === null ? "-" : `${(probe.wallMs / 1000).toFixed(1)}s`} (run ${probe.runMs === null ? "not logged" : `${(probe.runMs / 1000).toFixed(1)}s`}) reply="${probe.finalText}"${probe.error === null ? "" : ` | ${probe.error} | ${traceText(probe)}`}`,
      );
      if (probe.error !== null) {
        throw new Error(`the ${gateway.spec.engine} gateway failed its probe: ${probe.error}`);
      }
    }

    const rows = loadRows(args.root);
    const done = new Set(rows.map((row) => `${String(row.round)}:${row.engine}`));
    for (let round = 1; round <= args.rounds; round += 1) {
      const task = AB_TASKS[(round - 1) % AB_TASKS.length];
      const order: readonly Engine[] = round % 2 === 1 ? ["pi", "native"] : ["native", "pi"];
      for (const [index, engine] of order.entries()) {
        if (done.has(`${String(round)}:${engine}`)) {
          log(`round ${String(round)} ${task.id} ${engine}: already recorded, skipped`);
          continue;
        }
        const gateway = gateways.find((entry) => entry.spec.engine === engine);
        const connection = connections.get(engine);
        if (gateway === undefined || connection === undefined) {
          throw new Error(`no ${engine} gateway`);
        }
        const quiet = await waitQuiet();
        const row = await playRound({
          gateway,
          connection,
          runId: state.runId,
          round,
          task,
          position: index + 1,
          quiet,
        });
        fs.appendFileSync(rowsPath(args.root), `${JSON.stringify(row)}\n`);
        done.add(`${String(round)}:${engine}`);
        log(rowLine(row));
        await sleep(3000);
      }
      checkIsolation(gateways, realStateDir);
    }
  } finally {
    for (const connection of connections.values()) {
      connection.close();
    }
    for (const gateway of gateways) {
      await gateway.stop();
    }
    saveRunState(args.root, state);
  }
  const traces = countNamedUnder(realStateDir, state.runId);
  const store = path.join(realStateDir, "agents", "main", "sessions", "sessions.json");
  const storeHits = fs.existsSync(store) ? countInFile(store, state.runId) : 0;
  log(
    `isolation after the run: ${String(traces)} path(s) and ${String(storeHits)} session key(s) under the real state directory carry the run id`,
  );
  if (traces !== 0 || storeHits !== 0) {
    throw new Error("isolation violated: the run id appears under the real state directory");
  }
  writeReport(args.root, state, loadRows(args.root));
}

function loopLabel(state: RunState, engine: Engine): string {
  const value = state.nativeLoop[engine];
  return value === undefined ? "not reported" : String(value);
}

function writeReport(root: string, state: RunState, rows: readonly RoundRow[]): Summary {
  const own = rows.filter((row) => row.runId === state.runId);
  const summary = summarize(own);
  const titles = new Map(AB_TASKS.map((task) => [task.id, task.title]));
  const header = [
    `# Agent loop A/B — ${state.runId}`,
    "",
    `- Code: ${state.repoRoot} @ ${state.head}, dist built ${state.distMtime}`,
    `- Model: ${state.model === "" ? "unknown" : state.model}`,
    `- Network: ${networkLine(state.network)}`,
    `- Gateways: pi on 18795 (nativeLoop ${loopLabel(state, "pi")}), native on 18796 (nativeLoop ${loopLabel(state, "native")})`,
    `- Rounds: ${String(own.filter((row) => row.engine === "pi").length)} per engine; turns played one at a time, engines alternating`,
    "",
  ];
  const body = renderMarkdown({ rows: own, summary, titles });
  fs.writeFileSync(path.join(root, "summary.md"), `${header.join("\n")}\n${body}\n`);
  log(`summary written to ${path.join(root, "summary.md")}`);
  return summary;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "clean") {
    for (const engine of ENGINES) {
      const homeDir = specFor(args.root, engine).homeDir;
      if (fs.existsSync(homeDir)) {
        if (!homeDir.startsWith(`${args.root}/state-`)) {
          throw new Error(`refusing to remove ${homeDir}`);
        }
        fs.rmSync(homeDir, { recursive: true, force: true });
        log(`removed ${homeDir}`);
      }
    }
    const tokenFile = path.join(args.root, ".token");
    if (fs.existsSync(tokenFile)) {
      fs.rmSync(tokenFile, { force: true });
      log("removed the token file");
    }
    return;
  }
  if (args.command === "report") {
    const state = loadRunState(args.root);
    if (state === null) {
      throw new Error(`no run state under ${args.root}`);
    }
    writeReport(args.root, state, loadRows(args.root));
    return;
  }
  if (args.command === "setup") {
    const realHome = requireEnv("HOME");
    for (const report of setupCopies({
      root: args.root,
      realStateDir: path.join(realHome, ".kaijibot"),
      realHome,
      token: requireEnv("AB_GATEWAY_TOKEN"),
      fresh: args.fresh,
    })) {
      log(
        `copy ${report.engine}: ${String(report.seconds)}s, ${String(report.changes.length)} config changes`,
      );
      for (const change of report.changes) {
        log(`  ${change}`);
      }
    }
    return;
  }
  await runAll(args);
}

await main();

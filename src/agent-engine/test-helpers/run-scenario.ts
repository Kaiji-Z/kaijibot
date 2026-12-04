import { mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withTempHome } from "../../../test/helpers/temp-home.js";
import type { RecordedRequest, ScriptStep } from "./fake-model-server.js";
import { startFakeModelServer, type FakeModelServer } from "./fake-model-server.js";
import { PARITY_HOME_OPTIONS } from "./parity-home.js";

/**
 * Scenario driver for engine parity tests.
 *
 * Runs real turns through the production entry point `runEmbeddedPiAgent`
 * inside an isolated temp home, against the local fake model server, and
 * returns everything observable: every request body the engine sent, the
 * session JSONL it wrote, the gateway-facing event stream and the run result.
 * Nothing is mocked: a scenario exercises the loop exactly as a turn of the
 * gateway does.
 */

export const PARITY_PROVIDER_ID = "parity";
export const PARITY_MODEL_ID = "parity-model";
export const PARITY_SESSION_ID = "parity-session-0001";
export const PARITY_SESSION_KEY = "agent:main:main";
export const PARITY_AGENT_ID = "main";
export const PARITY_API_KEY = "test";

/** The one built-in tool parity scenarios expose by default. */
export const PARITY_DEFAULT_ALLOWED_TOOLS = ["read"];

/**
 * The only skill parity scenarios list. Without an allowlist the system
 * prompt would embed whatever `~/.agents/skills` holds on the machine running
 * the test, which makes request payloads non-comparable across machines.
 */
export const PARITY_SKILLS_ALLOWLIST = ["weather"];

export type ScenarioPaths = {
  home: string;
  agentDir: string;
  workspaceDir: string;
  sessionsDir: string;
  sessionFile: string;
};

export type ScenarioActionContext = {
  paths: ScenarioPaths;
  server: FakeModelServer;
  /** The gateway's steer entry point: `queueEmbeddedPiMessage`. */
  queueMessage: (sessionId: string, text: string) => boolean;
  /** The gateway's abort entry point: `abortEmbeddedPiRun`. */
  abortRun: (sessionId: string) => boolean;
};

export type ScenarioTurnAction = {
  /** Run once this many model requests have been received in the turn (1-based). */
  afterRequest: number;
  run: (ctx: ScenarioActionContext) => void | Promise<void>;
};

export type ScenarioTurn = {
  prompt: string;
  /** One scripted response per model request this turn is expected to make. */
  scripts: ScriptStep[][];
  actions?: ScenarioTurnAction[];
  /** Extra or overriding run params. Callbacks used by the harness always win. */
  params?: Record<string, unknown>;
};

export type RecordedAgentEvent = {
  stream: string;
  data: unknown;
};

export type ScenarioRunError = {
  name: string;
  message: string;
};

export type ScenarioTurnArtifacts = {
  requests: RecordedRequest[];
  events: RecordedAgentEvent[];
  blockReplies: string[];
  partialReplyTexts: string[];
  toolResults: unknown[];
  /** The run result, or undefined when the run threw (see `error`). */
  result: unknown;
  error: ScenarioRunError | null;
  /** Wall-clock duration of the runEmbeddedPiAgent call. */
  durationMs: number;
  /** Time from the turn start until the first model request reached the server. */
  timeToFirstRequestMs: number | null;
  /** Actions that never ran because the turn finished before their trigger. */
  skippedActions: number[];
  /** Log lines of the configured level and above (requires `captureLogs`). */
  logs: string[];
};

export type ScenarioArtifacts = {
  paths: ScenarioPaths;
  config: Record<string, unknown>;
  requests: RecordedRequest[];
  sessionFileExists: boolean;
  /** Raw session JSONL as written by the engine. */
  sessionJsonl: string;
  /** Parsed session JSONL entries, one per line. */
  sessionEntries: Array<Record<string, unknown>>;
  turns: ScenarioTurnArtifacts[];
  /** Every captured log line of the scenario (requires `captureLogs`). */
  logs: string[];
};

export type ScenarioOptions = {
  /** The turns to run, or a builder that receives the scenario paths first. */
  turns: ScenarioTurn[] | ((paths: ScenarioPaths) => ScenarioTurn[]);
  /** Mutate the config object before the first turn (after the parity defaults). */
  configure?: (config: Record<string, unknown>, paths: ScenarioPaths) => void;
  /** Runs after the directories exist and before the first turn. */
  setup?: (paths: ScenarioPaths) => Promise<void>;
  /** Runs after the last turn, while the temp home still exists. */
  afterRun?: (paths: ScenarioPaths) => Promise<void>;
  /**
   * Collect the runner's log lines into the artifacts. They expose internal
   * decisions — for example the numbers behind the overflow precheck — that
   * leave no trace on the wire.
   *
   * Logging is switched on for the rest of the test process the first time a
   * scenario asks for it (level: `KAIJIBOT_PARITY_LOG_LEVEL`, default `warn`).
   * Subsystem loggers bind to the logger that exists when they first write, so
   * the logger cannot be rebuilt between scenarios without losing them.
   */
  captureLogs?: boolean;
};

type ParityLogLevel = "warn" | "info" | "debug";

function resolveParityLogLevel(): ParityLogLevel {
  const raw = process.env.KAIJIBOT_PARITY_LOG_LEVEL;
  return raw === "info" || raw === "debug" ? raw : "warn";
}

type LogCapture = {
  lines: string[];
  stop: () => void;
};

type RunnerRuntime = {
  runEmbeddedPiAgent: (params: Record<string, unknown>) => Promise<unknown>;
  queueEmbeddedPiMessage: (sessionId: string, text: string) => boolean;
  abortEmbeddedPiRun: (sessionId: string) => boolean;
  resetState: () => void;
  startLogCapture: (file: string, level: ParityLogLevel) => LogCapture;
};

let processLogCapture: (LogCapture & { dir: string }) | undefined;

function ensureProcessLogCapture(runtime: RunnerRuntime): LogCapture {
  if (!processLogCapture) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "kaijibot-engine-parity-log-"));
    processLogCapture = {
      ...runtime.startLogCapture(path.join(dir, "parity.log"), resolveParityLogLevel()),
      dir,
    };
  }
  return processLogCapture;
}

/** Releases the process-wide log capture; call from `afterAll`. */
export function disposeParityHarness(): void {
  const capture = processLogCapture;
  processLogCapture = undefined;
  if (!capture) {
    return;
  }
  capture.stop();
  rmSync(capture.dir, { recursive: true, force: true });
}

let runtimePromise: Promise<RunnerRuntime> | undefined;

function formatLogLine(logObj: Record<string, unknown>): string {
  return Object.keys(logObj)
    .filter((key) => /^\d+$/u.test(key))
    .toSorted((left, right) => Number(left) - Number(right))
    .map((key) => {
      const value = logObj[key];
      return typeof value === "string" ? value : JSON.stringify(value);
    })
    .join(" ");
}

/**
 * The runner is loaded lazily so the first import already sees the temp home.
 * Module-level caches (models.json readiness, plugin loader, config snapshot)
 * outlive a scenario, so they are reset before every run.
 */
function loadRuntime(): Promise<RunnerRuntime> {
  runtimePromise ??= (async () => {
    const [config, sessionStore, agentEvents, bootstrapCache, pluginsRuntime, run, runs, logger] =
      await Promise.all([
        import("../../config/config.js"),
        import("../../config/sessions/store.js"),
        import("../../infra/agent-events.js"),
        import("../../agents/bootstrap-cache.js"),
        import("../../plugins/runtime/index.js"),
        import("../../agents/pi-embedded-runner/run.js"),
        import("../../agents/pi-embedded-runner/runs.js"),
        import("../../logging/logger.js"),
      ]);
    const [loaderFixtures, providerRuntime, modelsConfigState] = await Promise.all([
      import("../../plugins/loader.test-fixtures.js"),
      import("../../plugins/provider-runtime.js"),
      import("../../agents/models-config-state.js"),
    ]);
    // Resetting the runner's module state before every scenario makes some of
    // its modules register a fresh `process.on("exit")` hook each time.
    process.setMaxListeners(Math.max(process.getMaxListeners(), 100));
    return {
      runEmbeddedPiAgent: (params) =>
        run.runEmbeddedPiAgent(
          params as Parameters<typeof run.runEmbeddedPiAgent>[0],
        ) as Promise<unknown>,
      queueEmbeddedPiMessage: (sessionId, text) => runs.queueEmbeddedPiMessage(sessionId, text),
      abortEmbeddedPiRun: (sessionId) => runs.abortEmbeddedPiRun(sessionId),
      resetState: () => {
        config.clearRuntimeConfigSnapshot();
        config.clearConfigCache();
        sessionStore.clearSessionStoreCacheForTest();
        agentEvents.resetAgentRunContextForTest();
        bootstrapCache.clearAllBootstrapSnapshots();
        pluginsRuntime.clearGatewaySubagentRuntime();
        loaderFixtures.resetPluginLoaderTestStateForTest();
        providerRuntime.resetProviderRuntimeHookCacheForTest();
        modelsConfigState.resetModelsJsonReadyCacheForTest();
      },
      startLogCapture: (file, level) => {
        const lines: string[] = [];
        logger.setLoggerOverride({ level, file });
        const unregister = logger.registerLogTransport((logObj) => {
          lines.push(formatLogLine(logObj));
        });
        return {
          lines,
          stop: () => {
            unregister();
            logger.resetLogger();
          },
        };
      },
    };
  })();
  return runtimePromise;
}

function buildParityConfig(params: {
  baseUrl: string;
  paths: ScenarioPaths;
  configure?: ScenarioOptions["configure"];
}): Record<string, unknown> {
  const config: Record<string, unknown> = {
    agents: {
      defaults: {
        workspace: params.paths.workspaceDir,
        model: { primary: `${PARITY_PROVIDER_ID}/${PARITY_MODEL_ID}` },
        skills: [...PARITY_SKILLS_ALLOWLIST],
        // Pin loop switches to the frozen parity baseline (off) so scenarios
        // that test a switch enable only what they test.
        loop: {
          stableSystemPrompt: false,
          contextBudgetTokens: 0,
          checkpointTool: false,
          visibleToolErrors: false,
          untrustedMarking: false,
          webFetchExtract: false,
          heavyTurnHints: false,
          summaryTruncationGuard: false,
        },
      },
    },
    models: {
      mode: "replace",
      providers: {
        [PARITY_PROVIDER_ID]: {
          baseUrl: params.baseUrl,
          apiKey: PARITY_API_KEY,
          api: "openai-completions",
          models: [
            {
              id: PARITY_MODEL_ID,
              name: PARITY_MODEL_ID,
              api: "openai-completions",
              reasoning: false,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128_000,
              maxTokens: 4096,
            },
          ],
        },
      },
    },
    tools: { allow: [...PARITY_DEFAULT_ALLOWED_TOOLS] },
    // The cognitive layer runs its own LLM calls after a user turn; parity
    // scenarios must only ever talk to the fake model server.
    cognitive: { enabled: false },
  };
  params.configure?.(config, params.paths);
  return config;
}

function describeError(err: unknown): ScenarioRunError {
  if (err instanceof Error) {
    return { name: err.name, message: err.message };
  }
  return { name: "unknown", message: String(err) };
}

async function runTurn(params: {
  index: number;
  paths: ScenarioPaths;
  config: Record<string, unknown>;
  runtime: RunnerRuntime;
  server: FakeModelServer;
  turn: ScenarioTurn;
  /** Shared sink of captured log lines; stays empty when not capturing. */
  logLines: string[];
}): Promise<ScenarioTurnArtifacts> {
  const { turn, server, runtime, paths, logLines } = params;
  server.enqueue(...turn.scripts);
  const logsBefore = logLines.length;

  const events: RecordedAgentEvent[] = [];
  const blockReplies: string[] = [];
  const partialReplyTexts: string[] = [];
  const toolResults: unknown[] = [];
  const skippedActions: number[] = [];
  const requestsBefore = server.requests.length;
  const startedAt = Date.now();
  let settleTurn: (() => void) | undefined;
  const turnSettled = new Promise<void>((resolve) => {
    settleTurn = resolve;
  });

  const actionTasks = (turn.actions ?? []).map(async (action, actionIndex) => {
    await Promise.race([server.waitForRequest(requestsBefore + action.afterRequest), turnSettled]);
    if (server.requests.length < requestsBefore + action.afterRequest) {
      skippedActions.push(actionIndex);
      return;
    }
    await action.run({
      paths,
      server,
      queueMessage: runtime.queueEmbeddedPiMessage,
      abortRun: runtime.abortEmbeddedPiRun,
    });
  });

  let result: unknown;
  let error: ScenarioRunError | null = null;
  try {
    result = await runtime.runEmbeddedPiAgent({
      sessionId: PARITY_SESSION_ID,
      sessionKey: PARITY_SESSION_KEY,
      agentId: PARITY_AGENT_ID,
      trigger: "user",
      sessionFile: paths.sessionFile,
      workspaceDir: paths.workspaceDir,
      agentDir: paths.agentDir,
      config: params.config,
      provider: PARITY_PROVIDER_ID,
      model: PARITY_MODEL_ID,
      thinkLevel: "off",
      timeoutMs: 30_000,
      runId: `parity-${params.index}`,
      prompt: turn.prompt,
      enqueue: async <T>(task: () => Promise<T>) => await task(),
      onAgentEvent: (evt: RecordedAgentEvent) => {
        events.push({ stream: evt.stream, data: structuredClone(evt.data) });
      },
      onBlockReply: (payload: { text?: string }) => {
        if (typeof payload.text === "string") {
          blockReplies.push(payload.text);
        }
      },
      onPartialReply: (payload: { text?: string }) => {
        if (typeof payload.text === "string") {
          partialReplyTexts.push(payload.text);
        }
      },
      onToolResult: (payload: unknown) => {
        toolResults.push(structuredClone(payload));
      },
      ...turn.params,
    });
  } catch (err) {
    error = describeError(err);
  } finally {
    settleTurn?.();
  }
  await Promise.all(actionTasks);

  const requests = server.requests.slice(requestsBefore);
  const firstRequest = requests[0];
  return {
    requests,
    events,
    blockReplies,
    partialReplyTexts,
    toolResults,
    result,
    error,
    durationMs: Date.now() - startedAt,
    timeToFirstRequestMs: firstRequest ? firstRequest.receivedAt - startedAt : null,
    skippedActions: skippedActions.toSorted((left, right) => left - right),
    logs: logLines.slice(logsBefore),
  };
}

async function readSessionFile(sessionFile: string): Promise<{
  exists: boolean;
  raw: string;
  entries: Array<Record<string, unknown>>;
}> {
  let raw: string;
  try {
    raw = await fs.readFile(sessionFile, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { exists: false, raw: "", entries: [] };
    }
    throw err;
  }
  const entries: Array<Record<string, unknown>> = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    entries.push(JSON.parse(line) as Record<string, unknown>);
  }
  return { exists: true, raw, entries };
}

async function runScenarioInHome(
  options: ScenarioOptions,
  server: FakeModelServer,
  home: string,
): Promise<ScenarioArtifacts> {
  const bundledPluginsDir = process.env.KAIJIBOT_BUNDLED_PLUGINS_DIR;
  const paths: ScenarioPaths = {
    home,
    agentDir: path.join(home, "agent"),
    workspaceDir: path.join(home, "workspace"),
    sessionsDir: path.join(home, ".kaijibot", "agents", PARITY_AGENT_ID, "sessions"),
    sessionFile: "",
  };
  paths.sessionFile = path.join(paths.sessionsDir, `${PARITY_SESSION_ID}.jsonl`);
  const dirs = [paths.agentDir, paths.workspaceDir, paths.sessionsDir];
  if (bundledPluginsDir) {
    dirs.push(bundledPluginsDir);
  }
  await Promise.all(dirs.map(async (dir) => await fs.mkdir(dir, { recursive: true })));

  const runtime = await loadRuntime();
  runtime.resetState();
  // Process-wide on purpose: a rebuilt logger would orphan the subsystem
  // loggers that already bound to it (see ScenarioOptions.captureLogs).
  const logLines = options.captureLogs ? ensureProcessLogCapture(runtime).lines : [];

  await options.setup?.(paths);
  const config = buildParityConfig({
    baseUrl: server.baseUrl,
    paths,
    configure: options.configure,
  });
  const turns = typeof options.turns === "function" ? options.turns(paths) : options.turns;

  const turnArtifacts: ScenarioTurnArtifacts[] = [];
  for (const [index, turn] of turns.entries()) {
    turnArtifacts.push(
      await runTurn({
        index,
        paths,
        config,
        runtime,
        server,
        turn,
        logLines,
      }),
    );
  }

  await options.afterRun?.(paths);
  const session = await readSessionFile(paths.sessionFile);
  return {
    paths,
    config,
    requests: [...server.requests],
    sessionFileExists: session.exists,
    sessionJsonl: session.raw,
    sessionEntries: session.entries,
    turns: turnArtifacts,
    logs: [...logLines],
  };
}

/** The env every parity scenario runs under; restored when the scenario ends. */
const PARITY_ENV = {
  // An empty bundled-plugin root keeps the ~60 bundled extensions out of
  // parity runs; they add startup cost and nothing under test.
  KAIJIBOT_BUNDLED_PLUGINS_DIR: (home: string) => path.join(home, "empty-bundled-plugins"),
  KAIJIBOT_CONFIG_PATH: undefined,
  KAIJIBOT_AGENT_DIR: undefined,
  PI_CODING_AGENT_DIR: undefined,
} as const;

export async function runScenario(options: ScenarioOptions): Promise<ScenarioArtifacts> {
  const server = await startFakeModelServer();
  try {
    return await withTempHome(async (home) => await runScenarioInHome(options, server, home), {
      ...PARITY_HOME_OPTIONS,
      env: PARITY_ENV,
    });
  } finally {
    await server.close();
  }
}

/**
 * Pays the process-wide one-time cost of the first real turn (under vitest the
 * plugin SDK alias transpiles a second copy of the core source graph through
 * jiti, roughly 40s) so it is not attributed to the first scenario under test.
 */
export async function warmUpParityHarness(): Promise<void> {
  await runScenario({
    turns: [
      {
        prompt: "warm up",
        scripts: [
          [
            { type: "text", text: "warm" },
            { type: "finish", reason: "stop" },
          ],
        ],
      },
    ],
  });
}

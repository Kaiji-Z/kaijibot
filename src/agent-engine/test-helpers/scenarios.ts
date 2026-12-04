import fs from "node:fs/promises";
import path from "node:path";
import type { ScriptStep } from "./fake-model-server.js";
import {
  PARITY_DEFAULT_ALLOWED_TOOLS,
  PARITY_SESSION_ID,
  type ScenarioActionContext,
  type ScenarioOptions,
  type ScenarioPaths,
  type ScenarioTurn,
} from "./run-scenario.js";

/**
 * The parity scenario set. Every builder returns the scenario on its own;
 * `engine-parity.test.ts` runs it and asserts what it leaves behind.
 *
 * Numbering is stable (referenced from docs/ACCEPTANCE.md §8 and the findings
 * list): S1 plain text, S2 single tool call, S3 multi-step + parallel tool
 * calls, S4 mid-turn steer, S5 abort, S6 idle timeout, S7 model HTTP error,
 * S8 implicit prompt handling, S9 unknown tool, S10 compaction (S10 pi's own
 * threshold compaction, S10b window too small for the system prompt, S10c
 * preemptive compaction, S10d configured reserve ignored, S10e overflow
 * refusal on a fresh session), S11 pre-existing session file, S12
 * transient run, S13 sessions_yield, S14 missing API key, S15 request prefix
 * stability, S16 pi's built-in bash tool, S17 the compaction safeguard, S18
 * the file tools (write, edit, read), S19 compaction thresholds from the
 * settings file, S20 stage timing on session entries, S21 the system prompt,
 * the tools and the earlier messages repeated byte for byte across turns, S22
 * a context budget compacting a turn the model's window would let through, S23
 * the checkpoint tool, S24 forced-thinking clamp at thinking off.
 */

export type ScenarioSpec = Omit<ScenarioOptions, "engine">;
export type TurnActionRun = (ctx: ScenarioActionContext) => void | Promise<void>;

export const WORKSPACE_FILES = {
  "alpha.txt": "PARITY-ALPHA-3c91\n",
  "beta.txt": "PARITY-BETA-8d27\n",
  "gamma.txt": "PARITY-GAMMA-e540\n",
} as const;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** A model reply made of plain text. */
export function textScript(
  reply: string,
  usage?: { promptTokens: number; completionTokens: number },
): ScriptStep[] {
  return [
    ...(usage ? [{ type: "usage" as const, ...usage }] : []),
    { type: "text", text: reply },
    { type: "finish", reason: "stop" },
  ];
}

type ToolCallSpec = { id: string; name: string; args: Record<string, unknown> };

/** A model reply that requests tool calls. */
export function toolCallScript(calls: ToolCallSpec[]): ScriptStep[] {
  return [
    ...calls.map((call) => ({ type: "toolCall" as const, ...call })),
    { type: "finish", reason: "tool_calls" },
  ];
}

function fileIn(paths: ScenarioPaths, name: keyof typeof WORKSPACE_FILES): string {
  return path.join(paths.workspaceDir, name);
}

function readCall(id: string, paths: ScenarioPaths, name: keyof typeof WORKSPACE_FILES) {
  return { id, name: "read", args: { path: fileIn(paths, name) } };
}

async function writeWorkspaceFiles(paths: ScenarioPaths): Promise<void> {
  for (const [name, content] of Object.entries(WORKSPACE_FILES)) {
    await fs.writeFile(path.join(paths.workspaceDir, name), content);
  }
}

type ConfigObject = Record<string, unknown>;

function nestedObject(parent: ConfigObject, key: string): ConfigObject {
  const existing = parent[key];
  if (existing !== undefined && typeof existing === "object" && existing !== null) {
    return existing as ConfigObject;
  }
  const created: ConfigObject = {};
  parent[key] = created;
  return created;
}

/** `agents.defaults` of the scenario config, created on demand. */
export function agentDefaults(config: ConfigObject): ConfigObject {
  return nestedObject(nestedObject(config, "agents"), "defaults");
}

/** Widens the tool allowlist of a scenario (the default exposes only `read`). */
export function allowTools(config: ConfigObject, ...names: string[]): void {
  config.tools = { allow: [...PARITY_DEFAULT_ALLOWED_TOOLS, ...names] };
}

function textTurn(prompt: string, reply: string): ScenarioTurn[] {
  return [{ prompt, scripts: [textScript(reply)] }];
}

// --- S1 ---------------------------------------------------------------------

export function plainText(prompt = "hello parity", reply = "Hello from fake"): ScenarioSpec {
  return { turns: textTurn(prompt, reply) };
}

// --- S2 ---------------------------------------------------------------------

export function singleToolCall(): ScenarioSpec {
  return {
    setup: writeWorkspaceFiles,
    turns: (paths) => [
      {
        prompt: "Read alpha.txt and tell me the marker",
        scripts: [
          toolCallScript([readCall("call_alpha", paths, "alpha.txt")]),
          textScript("The marker is PARITY-ALPHA-3c91"),
        ],
      },
    ],
  };
}

// --- S3 ---------------------------------------------------------------------

export function multiToolCalls(): ScenarioSpec {
  return {
    setup: writeWorkspaceFiles,
    turns: (paths) => [
      {
        prompt: "Read all three files, then summarize",
        scripts: [
          // Two calls in one reply must both execute before the next request.
          toolCallScript([
            readCall("call_alpha", paths, "alpha.txt"),
            readCall("call_beta", paths, "beta.txt"),
          ]),
          toolCallScript([readCall("call_gamma", paths, "gamma.txt")]),
          textScript("Summary: alpha, beta, gamma"),
        ],
      },
    ],
  };
}

// --- S4 ---------------------------------------------------------------------

export type SteerScenario = {
  spec: ScenarioSpec;
  /** What `queueEmbeddedPiMessage` returned for the steer. */
  state: { queued: boolean | undefined };
};

export function steerMidTurn(): SteerScenario {
  const state = { queued: undefined as boolean | undefined };
  const run: TurnActionRun = async ({ queueMessage }) => {
    state.queued = queueMessage(PARITY_SESSION_ID, "STEER-NOTE: also mention beta");
  };
  return {
    state,
    spec: {
      setup: writeWorkspaceFiles,
      turns: (paths) => [
        {
          prompt: "Start the task",
          scripts: [
            toolCallScript([readCall("call_alpha", paths, "alpha.txt")]),
            textScript("Task done"),
          ],
          actions: [{ afterRequest: 1, run }],
        },
      ],
    },
  };
}

// --- S5 ---------------------------------------------------------------------

const abortableScript: ScriptStep[][] = [
  [
    { type: "text", text: "partial text" },
    { type: "delay", ms: 3000 },
    { type: "text", text: " never delivered" },
    { type: "finish", reason: "stop" },
  ],
];

/** Aborted through the run-level `abortSignal` param while the model streams. */
export function abortBySignalMidStream(): ScenarioSpec {
  const controller = new AbortController();
  const run: TurnActionRun = async () => {
    await sleep(150);
    controller.abort();
  };
  return {
    turns: [
      {
        prompt: "abort me",
        scripts: abortableScript,
        actions: [{ afterRequest: 1, run }],
        params: { abortSignal: controller.signal },
      },
    ],
  };
}

/** Aborted through the gateway's `abortEmbeddedPiRun` while the model streams. */
export function abortByGatewayMidStream(): ScenarioSpec {
  const run: TurnActionRun = async ({ abortRun }) => {
    await sleep(150);
    abortRun(PARITY_SESSION_ID);
  };
  return {
    turns: [{ prompt: "abort me", scripts: abortableScript, actions: [{ afterRequest: 1, run }] }],
  };
}

/** Aborted through the gateway while a tool is still executing. */
export function abortDuringTool(): ScenarioSpec {
  const run: TurnActionRun = async ({ abortRun }) => {
    await sleep(500);
    abortRun(PARITY_SESSION_ID);
  };
  return {
    configure: (config) => allowTools(config, "exec"),
    turns: [
      {
        prompt: "run the long command",
        scripts: [
          toolCallScript([{ id: "call_sleep", name: "exec", args: { command: "sleep 20" } }]),
          textScript("command finished"),
        ],
        actions: [{ afterRequest: 1, run }],
      },
    ],
  };
}

// --- S6 ---------------------------------------------------------------------

export function idleTimeout(): ScenarioSpec {
  return {
    configure: (config) => {
      agentDefaults(config).llm = { idleTimeoutSeconds: 1 };
    },
    turns: [
      {
        prompt: "go quiet mid-stream",
        scripts: [
          [
            { type: "text", text: "first chunk" },
            { type: "delay", ms: 8000 },
            { type: "text", text: " late chunk" },
            { type: "finish", reason: "stop" },
          ],
        ],
      },
    ],
  };
}

// --- S7 ---------------------------------------------------------------------

const serverError: ScriptStep[] = [
  {
    type: "httpError",
    status: 500,
    body: { error: { message: "parity boom", type: "server_error" } },
  },
];

export function modelHttpError(): ScenarioSpec {
  return {
    turns: [
      // More scripts than requests are expected: leftovers reveal retry counts.
      { prompt: "fail please", scripts: [serverError, serverError, serverError, serverError] },
    ],
  };
}

// --- S9 ---------------------------------------------------------------------

export function unknownToolCall(): ScenarioSpec {
  return {
    turns: [
      {
        prompt: "do the thing",
        scripts: [
          toolCallScript([{ id: "call_unknown", name: "no_such_tool", args: { x: 1 } }]),
          textScript("Recovered"),
        ],
      },
    ],
  };
}

// --- S10 --------------------------------------------------------------------

export const SUMMARY_REPLY = "PARITY-SUMMARY-1: the first question was asked and answered.";
const summaryScript: ScriptStep[] = textScript(SUMMARY_REPLY);

/** Shrinks the parity model's context window (128k by default). */
function smallWindowModel(config: ConfigObject, contextWindow: number): void {
  const providers = nestedObject(nestedObject(config, "models"), "providers");
  const parity = nestedObject(providers, "parity");
  const models = parity.models as Array<Record<string, unknown>>;
  models[0] = { ...models[0], contextWindow };
}

function compactionSettings(config: ConfigObject, settings: ConfigObject): void {
  agentDefaults(config).compaction = {
    reserveTokensFloor: 0,
    memoryFlush: { enabled: false },
    ...settings,
  };
}

/**
 * The engine's own threshold compaction at pi's default settings: a turn whose
 * reported context exceeds `contextWindow - 16384` is summarized as soon as it
 * ends. The session is too short to cut anything, so the summary describes an
 * empty conversation and the whole history stays in the context.
 *
 * No reserve is configured and the floor is 0, so the loop runs on pi's
 * default 16384, the value the recorded pi expectation was taken at: a
 * configured value never reached pi (F14) and would differ.
 */
export function endOfTurnCompaction(): ScenarioSpec {
  return {
    configure: (config) => {
      smallWindowModel(config, 32_000);
      compactionSettings(config, {});
    },
    captureLogs: true,
    turns: [
      {
        prompt: "first question",
        scripts: [
          textScript("First answer", { promptTokens: 20_000, completionTokens: 100 }),
          summaryScript,
        ],
      },
      { prompt: "second question", scripts: [textScript("Second answer")] },
      { prompt: "third question", scripts: [textScript("Third answer")] },
    ],
  };
}

// --- S10b -------------------------------------------------------------------

/**
 * On a 16k window even the system prompt does not fit under the default
 * reserve: the runner refuses the turn before any model request, with nothing
 * to compact. A second turn shows that every later turn is refused the same
 * way.
 */
export function contextOverflow(): ScenarioSpec {
  return {
    configure: (config) => {
      smallWindowModel(config, 16_000);
      compactionSettings(config, { reserveTokens: 14_000, keepRecentTokens: 2_000 });
    },
    captureLogs: true,
    turns: [
      { prompt: "overflow question", scripts: [textScript("unreachable")] },
      // The fake server keeps unused scripts, so turn 1's script answers this.
      { prompt: "next question", scripts: [] },
    ],
  };
}

// --- S10c -------------------------------------------------------------------

/** A reply long enough to dominate the estimated prompt of a 32k-window model. */
export const LONG_REPLY = "PARITY-LONG-LINE ".repeat(1_500);

/**
 * KaijiBot's preemptive compaction: the estimated prompt of the second turn
 * (anchored on the usage the model reported) exceeds `contextWindow - reserve`,
 * so the prompt is held back, the session compacted and the prompt retried.
 * The config asks for a 24k reserve; the run logs show the engine using pi's
 * default 16384 instead (F14). Nothing can be cut from a single exchange, so
 * the summary describes an empty conversation.
 */
export function preemptiveCompaction(): ScenarioSpec {
  return {
    configure: (config) => {
      smallWindowModel(config, 32_000);
      compactionSettings(config, { reserveTokens: 24_000, keepRecentTokens: 2_000 });
    },
    captureLogs: true,
    turns: [
      {
        prompt: "first question",
        scripts: [textScript(LONG_REPLY, { promptTokens: 11_000, completionTokens: 1_000 })],
      },
      {
        prompt: "second question",
        scripts: [summaryScript, textScript("Second answer")],
      },
    ],
  };
}

// --- S10d -------------------------------------------------------------------

/**
 * The consequence of F14: with a 30k reserve on a 32k window a 5k context should
 * be compacted, but both pi's threshold and the overflow precheck run on the
 * default 16384 reserve, so nothing is compacted at all.
 */
export function configuredReserveIgnored(): ScenarioSpec {
  return {
    configure: (config) => {
      smallWindowModel(config, 32_000);
      compactionSettings(config, { reserveTokens: 30_000, keepRecentTokens: 2_000 });
    },
    captureLogs: true,
    turns: [
      {
        prompt: "first question",
        scripts: [textScript("First answer", { promptTokens: 5_000, completionTokens: 100 })],
      },
      { prompt: "second question", scripts: [textScript("Second answer")] },
    ],
  };
}

// --- S10e -------------------------------------------------------------------

/** A first prompt far beyond what a 32k window can hold. */
export const OVERSIZED_PROMPT = "PARITY-OVERSIZED-LINE ".repeat(7_500);

/**
 * A fresh session whose first turn is refused for context overflow: there is
 * nothing to compact, so the user gets the overflow message. The session file
 * is left without an assistant message — the F2 state — so the next, normal
 * turn is answered by the model and then fails to persist.
 */
export function overflowRefusalBricksSession(): ScenarioSpec {
  return {
    configure: (config) => smallWindowModel(config, 32_000),
    captureLogs: true,
    turns: [
      { prompt: OVERSIZED_PROMPT, scripts: [textScript("unreachable")] },
      // The fake server keeps unused scripts, so turn 1's script answers this.
      { prompt: "next question", scripts: [] },
    ],
  };
}

// --- S11 --------------------------------------------------------------------

/** A session header as the reset service writes it (`process.cwd()` as cwd). */
function sessionHeader(cwd: string): string {
  return `${JSON.stringify({
    type: "session",
    version: 3,
    id: PARITY_SESSION_ID,
    timestamp: "2026-11-28T00:00:00.000Z",
    cwd,
  })}\n`;
}

function sessionMessage(
  entryId: string,
  parentId: string | null,
  role: "user",
  content: string,
): string {
  return `${JSON.stringify({
    type: "message",
    id: entryId,
    parentId,
    timestamp: "2026-11-28T00:00:01.000Z",
    message: { role, content, timestamp: 1_793_846_401_000 },
  })}\n`;
}

function preCreateSessionFile(lines: (paths: ScenarioPaths) => string[]) {
  return async (paths: ScenarioPaths): Promise<void> => {
    await fs.writeFile(paths.sessionFile, lines(paths).join(""));
  };
}

/**
 * The session file exists but holds only its header — exactly what `/new`
 * leaves behind (`src/gateway/session-reset-service.ts` writes the header,
 * with the process cwd, before the next turn runs). A second turn follows so
 * the test can see whether the session recovers.
 */
export function headerOnlySessionFile(): ScenarioSpec {
  return {
    setup: preCreateSessionFile(() => [sessionHeader(process.cwd())]),
    turns: [
      ...textTurn("first message after /new", "First reply"),
      ...textTurn("second message", "Second reply"),
    ],
  };
}

/** The session file exists but is empty (what a failed first turn can leave). */
export function emptySessionFile(): ScenarioSpec {
  return {
    setup: preCreateSessionFile(() => [""]),
    turns: textTurn("continue after empty file", "Continued"),
  };
}

/**
 * The session file holds a header and the previous user prompt, but no
 * assistant reply (the previous run failed before the model answered).
 */
export function unansweredUserMessageSessionFile(): ScenarioSpec {
  return {
    setup: preCreateSessionFile(() => [
      sessionHeader(process.cwd()),
      sessionMessage("aaaa0001", null, "user", "UNANSWERED-PREVIOUS-PROMPT"),
    ]),
    turns: textTurn("try again", "Retried"),
  };
}

// --- S12 --------------------------------------------------------------------

export function transientRun(): ScenarioSpec {
  return {
    turns: [{ ...textTurn("ephemeral", "Transient reply")[0], params: { transient: true } }],
  };
}

// --- S13 --------------------------------------------------------------------

export const YIELD_MESSAGE = "waiting for subagent";
/** What the sessions_yield tool returns to the model (pretty-printed JSON). */
export const YIELD_RESULT_TEXT = JSON.stringify(
  { status: "yielded", message: YIELD_MESSAGE },
  null,
  2,
);

export function sessionsYield(): ScenarioSpec {
  return {
    configure: (config) => allowTools(config, "sessions_yield"),
    turns: [
      {
        prompt: "wait for the subagent",
        scripts: [
          toolCallScript([
            { id: "call_yield", name: "sessions_yield", args: { message: YIELD_MESSAGE } },
          ]),
          textScript("resumed after the follow-up event"),
        ],
      },
    ],
  };
}

// --- S14 --------------------------------------------------------------------

/**
 * A provider that needs a key and has none. The base URL must not be local:
 * loopback providers get a synthetic local auth and send no Authorization
 * header at all, which is a different (working) path.
 */
export function missingApiKey(): ScenarioSpec {
  return {
    configure: (config) => {
      const providers = nestedObject(nestedObject(config, "models"), "providers");
      const parity = nestedObject(providers, "parity");
      parity.baseUrl = "http://parity.invalid/v1";
      delete parity.apiKey;
    },
    turns: textTurn("no key configured", "unreachable"),
  };
}

// --- S16 --------------------------------------------------------------------

export type BuiltInBashScenario = {
  spec: ScenarioSpec;
  /** Content of the file the `bash` call writes, read after the run; null when absent. */
  state: { bashFileContent: string | null };
};

/** The model calls pi's built-in `bash` tool, which no KaijiBot config enabled. */
export function builtInBashTool(): BuiltInBashScenario {
  const state = { bashFileContent: null as string | null };
  return {
    state,
    spec: {
      turns: [
        {
          prompt: "write the marker with bash",
          scripts: [
            toolCallScript([
              {
                id: "call_bash",
                name: "bash",
                args: { command: "echo parity-bash > bash.txt" },
              },
            ]),
            textScript("Marker written"),
          ],
        },
      ],
      afterRun: async (paths) => {
        try {
          state.bashFileContent = await fs.readFile(
            path.join(paths.workspaceDir, "bash.txt"),
            "utf8",
          );
        } catch {
          state.bashFileContent = null;
        }
      },
    },
  };
}

// --- S15 --------------------------------------------------------------------

export function prefixStability(): ScenarioSpec {
  return {
    turns: [
      ...textTurn("first question", "First answer"),
      ...textTurn("second question", "Second answer"),
    ],
  };
}

// --- S17 --------------------------------------------------------------------

export const SAFEGUARD_SUMMARY_REPLY =
  "PARITY-SAFEGUARD-SUMMARY: the user asked a first question and received a long answer.";

/** About 20000 tokens by the engine's estimate; `keepRecentTokens` keeps 20000. */
export const SAFEGUARD_LONG_REPLY = "PARITY-SAFEGUARD-LINE ".repeat(3_640);

/**
 * The compaction safeguard (`compaction.mode: "safeguard"`): KaijiBot's own
 * summary prompt, identifier rules and split-turn context instead of the
 * engine's. The sixth reply reports a context over the threshold, and the cut
 * point lands on the long fifth reply: the four first exchanges are the history
 * to summarize and the turn that is split gets a prefix summary. The safeguard
 * asks the model for both, keeps the three latest exchanges of the history
 * verbatim and summarizes the oldest. A seventh prompt shows the conversation
 * continuing from the summary.
 *
 * No reserve is configured and the floor is 0, so the loop runs on pi's
 * default 16384, the value the recorded pi expectation was taken at (F14).
 */
export function safeguardCompaction(): ScenarioSpec {
  return {
    configure: (config) => {
      smallWindowModel(config, 48_000);
      compactionSettings(config, { mode: "safeguard" });
    },
    captureLogs: true,
    turns: [
      ...textTurn("first question", "First answer"),
      ...textTurn("second question", "Second answer"),
      ...textTurn("third question", "Third answer"),
      ...textTurn("fourth question", "Fourth answer"),
      { prompt: "fifth question", scripts: [textScript(SAFEGUARD_LONG_REPLY)] },
      {
        prompt: "sixth question",
        scripts: [
          textScript("Sixth answer", { promptTokens: 32_000, completionTokens: 100 }),
          // One summary for the history, one for the prefix of the split turn.
          textScript(SAFEGUARD_SUMMARY_REPLY),
          textScript(SAFEGUARD_SUMMARY_REPLY),
        ],
      },
      { prompt: "seventh question", scripts: [textScript("Seventh answer")] },
    ],
  };
}

// --- S18 --------------------------------------------------------------------

export const FILE_TOOLS_ORIGINAL = "PARITY-NOTES first line\nreplace this line\nlast line\n";
export const FILE_TOOLS_EDITED = "PARITY-NOTES first line\nPARITY-EDITED line\nlast line\n";
export const FILE_TOOLS_REPLY = "The note reads: first line, PARITY-EDITED line, last line";

export type FileToolsScenario = {
  spec: ScenarioSpec;
  /** Content of the file the model wrote and edited, read after the run; null when absent. */
  state: { fileContent: string | null };
};

/**
 * The ported `write`, `edit` and `read` tools in one turn: the model creates a
 * file in a new directory, replaces one line of it and reads it back. The three
 * tools replace pi's own built-ins of the same name, so pi adds only `bash`
 * next to them (F1).
 */
export function fileToolsRoundTrip(): FileToolsScenario {
  const state = { fileContent: null as string | null };
  return {
    state,
    spec: {
      configure: (config) => {
        allowTools(config, "edit", "write");
      },
      turns: (paths) => {
        const file = path.join(paths.workspaceDir, "notes", "todo.txt");
        return [
          {
            prompt: "Create notes/todo.txt, fix its second line, then read it back",
            scripts: [
              toolCallScript([
                {
                  id: "call_write",
                  name: "write",
                  args: { path: file, content: FILE_TOOLS_ORIGINAL },
                },
              ]),
              toolCallScript([
                {
                  id: "call_edit",
                  name: "edit",
                  args: {
                    path: file,
                    edits: [{ oldText: "replace this line", newText: "PARITY-EDITED line" }],
                  },
                },
              ]),
              toolCallScript([{ id: "call_read", name: "read", args: { path: file } }]),
              textScript(FILE_TOOLS_REPLY),
            ],
          },
        ];
      },
      afterRun: async (paths) => {
        try {
          state.fileContent = await fs.readFile(
            path.join(paths.workspaceDir, "notes", "todo.txt"),
            "utf8",
          );
        } catch {
          state.fileContent = null;
        }
      },
    },
  };
}

// --- S19 --------------------------------------------------------------------

/** What the settings file of S19 asks the engine's compaction to use. */
export const SETTINGS_FILE_COMPACTION = { reserveTokens: 20_000, keepRecentTokens: 2_000 };

/** The turns of S19 on a 32k-window model: the first turn reports 12.1k of context. */
function lowContextTurns(): ScenarioTurn[] {
  return [
    {
      prompt: "first question",
      scripts: [
        textScript("First answer", { promptTokens: 12_000, completionTokens: 100 }),
        summaryScript,
      ],
    },
    { prompt: "second question", scripts: [textScript("Second answer")] },
    { prompt: "third question", scripts: [textScript("Third answer")] },
  ];
}

export type SettingsFileScenario = {
  spec: ScenarioSpec;
  /** The settings file as the run left it; null when it is gone. */
  state: { settingsFile: string | null };
};

/**
 * The compaction thresholds come from pi's settings file
 * (`<agentDir>/settings.json`), which the engine reads. With the file's 20k
 * reserve the 32k window leaves 12k, and the first turn's 12.1k of context is
 * over that line: the engine summarizes the turn it just completed, as in
 * S10. `settingsFileCompactionControl` runs the same turns without the file.
 */
export function settingsFileCompaction(): SettingsFileScenario {
  const state = { settingsFile: null as string | null };
  return {
    state,
    spec: {
      configure: (config) => {
        smallWindowModel(config, 32_000);
        compactionSettings(config, {});
      },
      captureLogs: true,
      setup: async (paths) => {
        await fs.writeFile(
          path.join(paths.agentDir, "settings.json"),
          JSON.stringify({ compaction: SETTINGS_FILE_COMPACTION }, null, 2),
        );
      },
      turns: lowContextTurns(),
      afterRun: async (paths) => {
        try {
          state.settingsFile = await fs.readFile(
            path.join(paths.agentDir, "settings.json"),
            "utf8",
          );
        } catch {
          state.settingsFile = null;
        }
      },
    },
  };
}

/**
 * S19's turns with no settings file: the first turn's 12.1k of context stay
 * under the 15.6k that the default 16k reserve draws on a 32k window, so the
 * engine does not summarize that turn. KaijiBot's overflow precheck summarizes
 * before the second one instead: it estimates that prompt at 18k.
 */
export function settingsFileCompactionControl(): ScenarioSpec {
  return {
    configure: (config) => {
      smallWindowModel(config, 32_000);
      compactionSettings(config, {});
    },
    captureLogs: true,
    turns: lowContextTurns(),
  };
}

// --- S20 ---------------------------------------------------------------------

/**
 * S2's turn with `agents.defaults.loop.stageTiming` switched on: the same wire
 * traffic, and a `timing` object on every persisted assistant and tool-result
 * entry.
 */
export function stageTiming(): ScenarioSpec {
  return {
    ...singleToolCall(),
    configure: (config) => {
      nestedObject(agentDefaults(config), "loop").stageTiming = true;
    },
  };
}

// --- S21 ---------------------------------------------------------------------

/**
 * Two turns that each call a tool. A provider's prompt cache holds only for a
 * request that repeats an earlier one from the first byte: this scenario pins
 * that the loop sends the same system prompt and tools in every request and
 * repeats the earlier messages — the tool call and its result included — as
 * they were. S15 covers plain-text turns; this one covers the traffic a tool
 * turn leaves behind.
 */
export function promptCacheStability(): ScenarioSpec {
  return {
    setup: writeWorkspaceFiles,
    turns: (paths) => [
      {
        prompt: "Read alpha.txt and tell me the marker",
        scripts: [
          toolCallScript([readCall("call_alpha", paths, "alpha.txt")]),
          textScript("The marker is PARITY-ALPHA-3c91"),
        ],
      },
      {
        prompt: "Read beta.txt and tell me its marker",
        scripts: [
          toolCallScript([readCall("call_beta", paths, "beta.txt")]),
          textScript("The marker is PARITY-BETA-8d27"),
        ],
      },
    ],
  };
}

// --- S22 ---------------------------------------------------------------------

/** The context budget of S22; pi's default reserve (16384) is subtracted from it. */
export const CONTEXT_BUDGET_TOKENS = 30_000;
/** Long enough that the cut of S22 lands on the second turn's prompt. */
export const BUDGET_LONG_PROMPT = "PARITY-BUDGET-LINE ".repeat(600);

/**
 * A context budget (`agents.defaults.loop.contextBudgetTokens`) on a window no
 * turn would ever reach: the second turn reports 45,000 tokens and is summarized
 * when it ends. The cut lands just ahead of that turn's prompt — the runner
 * stores context entries before every prompt, and they move with it — so pi's
 * rule calls the turn split and the first exchange is summarized as its prefix.
 * The finished compaction tells the hooks (`compaction:after`) and, as before,
 * nobody else (F13). `contextBudgetControl` runs the same turns without the
 * budget.
 */
export function contextBudgetCompaction(): ScenarioSpec {
  return {
    configure: (config) => {
      smallWindowModel(config, 1_000_000);
      compactionSettings(config, { keepRecentTokens: 2_000 });
      nestedObject(agentDefaults(config), "loop").contextBudgetTokens = CONTEXT_BUDGET_TOKENS;
    },
    captureLogs: true,
    turns: budgetTurns(),
  };
}

export function contextBudgetControl(): ScenarioSpec {
  return {
    configure: (config) => {
      smallWindowModel(config, 1_000_000);
      compactionSettings(config, { keepRecentTokens: 2_000 });
    },
    captureLogs: true,
    turns: budgetTurns(),
  };
}

function budgetTurns(): ScenarioTurn[] {
  return [
    { prompt: "first question", scripts: [textScript("First answer")] },
    {
      prompt: BUDGET_LONG_PROMPT,
      scripts: [
        textScript("Second answer", { promptTokens: 45_000, completionTokens: 100 }),
        summaryScript,
      ],
    },
    { prompt: "third question", scripts: [textScript("Third answer")] },
  ];
}

// --- S23 ---------------------------------------------------------------------

export const CHECKPOINT_REPLY = "The marker is PARITY-ALPHA-3c91";

/**
 * The `checkpoint` tool (`agents.defaults.loop.checkpointTool`): after a first
 * exchange, the agent calls `checkpoint` next to a file read. When that step
 * ends, the session is summarized with the tool's instructions — the cut lands
 * just ahead of the long second prompt (S22), so the first exchange is what
 * the summary describes — and the loop goes on from the summary to read the
 * file. The finished compaction tells the hooks (`compaction:after`). Without
 * the switch the tool is not offered and nothing is compacted
 * (`checkpointToolControl`).
 */
export function checkpointTool(): ScenarioSpec {
  return {
    setup: writeWorkspaceFiles,
    configure: (config) => {
      compactionSettings(config, { keepRecentTokens: 2_000 });
      nestedObject(agentDefaults(config), "loop").checkpointTool = true;
    },
    captureLogs: true,
    turns: (paths) => [
      { prompt: "first question", scripts: [textScript("First answer")] },
      {
        prompt: BUDGET_LONG_PROMPT,
        scripts: [
          toolCallScript([
            { id: "call_checkpoint", name: "checkpoint", args: {} },
            readCall("call_alpha", paths, "alpha.txt"),
          ]),
          summaryScript,
          textScript(CHECKPOINT_REPLY),
        ],
      },
    ],
  };
}

export function checkpointToolControl(): ScenarioSpec {
  return {
    setup: writeWorkspaceFiles,
    configure: (config) => {
      compactionSettings(config, { keepRecentTokens: 2_000 });
    },
    captureLogs: true,
    turns: (paths) => [
      { prompt: "first question", scripts: [textScript("First answer")] },
      {
        prompt: BUDGET_LONG_PROMPT,
        scripts: [
          toolCallScript([readCall("call_alpha", paths, "alpha.txt")]),
          textScript(CHECKPOINT_REPLY),
        ],
      },
    ],
  };
}

// --- S24 ---------------------------------------------------------------------

/**
 * What a model entry declares when the model always thinks: the effort each
 * level sends instead of switching thinking off (pi-ai's `thinkingLevelMap`).
 */
export const FORCED_THINKING_LEVEL_MAP = {
  off: "low",
  minimal: "low",
  low: "low",
  medium: "high",
  xhigh: "max",
};

export const FORCED_THINKING_REPLY = "OK from the always-thinking model";
export const PLAIN_ZAI_REPLY = "OK from the model that can stop thinking";

/**
 * The forced-thinking clamp: the zai provider with two models on the fake
 * server, neither known to the plugin by id. One declares in its entry that it
 * always thinks (`thinkingLevelMap` names the effort of every level, `off`
 * included); the other declares nothing. Both are asked at thinking `off`. The
 * declared model's request asks for thinking at its lowest effort and never for
 * `disabled`; the other model's request is the one pi-ai builds for a
 * zai-format model, untouched.
 */
export function forcedThinkingClamp(): ScenarioSpec {
  return {
    configure: (config) => {
      const providers = nestedObject(nestedObject(config, "models"), "providers");
      const parity = providers.parity as { baseUrl?: string; apiKey?: string; api?: string };
      const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      providers.zai = {
        baseUrl: parity.baseUrl,
        apiKey: parity.apiKey,
        api: parity.api,
        models: [
          {
            id: "glm-test-forced",
            name: "GLM test, always thinking",
            reasoning: true,
            input: ["text"],
            cost,
            contextWindow: 128_000,
            maxTokens: 4096,
            thinkingLevelMap: { ...FORCED_THINKING_LEVEL_MAP },
          },
          {
            id: "glm-test-plain",
            name: "GLM test, can stop thinking",
            reasoning: true,
            input: ["text"],
            cost,
            contextWindow: 128_000,
            maxTokens: 4096,
          },
        ],
      };
    },
    captureLogs: true,
    turns: [
      {
        prompt: "always-thinking model at off",
        scripts: [textScript(FORCED_THINKING_REPLY)],
        params: { provider: "zai", model: "glm-test-forced" },
      },
      {
        prompt: "other model at off",
        scripts: [textScript(PLAIN_ZAI_REPLY)],
        params: { provider: "zai", model: "glm-test-plain" },
      },
    ],
  };
}

// --- S25 ---------------------------------------------------------------------

/** What the fake model gets out of a summary before its output limit cuts it off. */
export const CUT_OFF_SUMMARY_PREFIX = "## Goal\nPARITY-CUT-OFF half a summary";

/** A summary reply the provider ends at its output limit. */
const cutOffSummaryScript: ScriptStep[] = [
  { type: "text", text: CUT_OFF_SUMMARY_PREFIX },
  { type: "finish", reason: "length" },
];

/** The parity model on a window no turn reaches, with an output limit above the reserve. */
function roomyModel(config: ConfigObject): void {
  smallWindowModel(config, 1_000_000);
  const providers = nestedObject(nestedObject(config, "models"), "providers");
  const parity = nestedObject(providers, "parity");
  const models = parity.models as Array<Record<string, unknown>>;
  models[0] = { ...models[0], maxTokens: 100_000 };
}

/**
 * The turns of S22. Each entry of `summaryScripts` and of `thirdTurn` is what
 * one request of that turn is answered with.
 */
function cutOffTurns(summaryScripts: ScriptStep[][], thirdTurn: ScriptStep[][]): ScenarioTurn[] {
  return [
    { prompt: "first question", scripts: [textScript("First answer")] },
    {
      prompt: BUDGET_LONG_PROMPT,
      scripts: [
        textScript("Second answer", { promptTokens: 45_000, completionTokens: 100 }),
        ...summaryScripts,
      ],
    },
    { prompt: "third question", scripts: thirdTurn },
  ];
}

/**
 * The summary truncation guard (`agents.defaults.loop.summaryTruncationGuard`)
 * on the turns of S22. The model's first answer to the summary request is cut
 * off at its output limit; the request is asked for again, without reasoning and
 * with the whole reserve, and only the whole summary is stored.
 * `summaryTruncationGuardCutOffTwice` is cut off both times: the compaction
 * fails, says why in the log, the history stays as it was, and the next turn
 * runs from it. `summaryCutOffControl` has the guard off: pi 0.79.4's loop
 * stored the fragment in place of the history.
 */
export function summaryTruncationGuard(): ScenarioSpec {
  return {
    configure: (config) => {
      roomyModel(config);
      compactionSettings(config, { keepRecentTokens: 2_000 });
      const loop = nestedObject(agentDefaults(config), "loop");
      loop.contextBudgetTokens = CONTEXT_BUDGET_TOKENS;
      loop.summaryTruncationGuard = true;
    },
    captureLogs: true,
    turns: cutOffTurns([cutOffSummaryScript, summaryScript], [textScript("Third answer")]),
  };
}

export function summaryTruncationGuardCutOffTwice(): ScenarioSpec {
  return {
    configure: (config) => {
      roomyModel(config);
      compactionSettings(config, { keepRecentTokens: 2_000 });
      const loop = nestedObject(agentDefaults(config), "loop");
      loop.contextBudgetTokens = CONTEXT_BUDGET_TOKENS;
      loop.summaryTruncationGuard = true;
    },
    captureLogs: true,
    turns: cutOffTurns(
      [cutOffSummaryScript, cutOffSummaryScript],
      // Still over the budget, the third prompt is preceded by another
      // compaction; its summary is cut off twice as well, then the turn is answered
      [cutOffSummaryScript, cutOffSummaryScript, textScript("Third answer")],
    ),
  };
}

export function summaryCutOffControl(): ScenarioSpec {
  return {
    configure: (config) => {
      roomyModel(config);
      compactionSettings(config, { keepRecentTokens: 2_000 });
      nestedObject(agentDefaults(config), "loop").contextBudgetTokens = CONTEXT_BUDGET_TOKENS;
    },
    captureLogs: true,
    turns: cutOffTurns([cutOffSummaryScript], [textScript("Third answer")]),
  };
}

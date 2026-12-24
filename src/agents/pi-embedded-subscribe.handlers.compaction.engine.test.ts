import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoopSessionEvent } from "../agent-engine/types.js";
import { clearInternalHooks, registerInternalHook } from "../hooks/internal-hooks.js";
import type { InternalHookEvent } from "../hooks/internal-hooks.js";
import {
  handleEngineCompactionEnd,
  handleEngineCompactionStart,
} from "./pi-embedded-subscribe.handlers.compaction.js";
import type { EmbeddedPiSubscribeContext } from "./pi-embedded-subscribe.handlers.types.js";

/**
 * The engine's own compaction and the hooks: under
 * `agents.defaults.loop.contextBudgetTokens` or `.checkpointTool` a finished
 * compaction tells `after_compaction` and the internal `compaction:after` (the
 * session-memory handler listens for it); without the switches the engine stays
 * as silent as pi's loop was (parity finding F13).
 */

const SESSION_FILE = "/tmp/engine-compaction-hooks/session.jsonl";

type CompactionEndEvent = Extract<LoopSessionEvent, { type: "compaction_end" }>;

// The plugin hook runner lives in a process-wide singleton that other test files
// in this lane may have initialized already, so a module mock would not reach
// the handler; the double goes into the singleton instead, and leaves it after.
const HOOK_RUNNER_STATE_KEY = Symbol.for("kaijibot.plugins.hook-runner-global-state");
type HookRunnerGlobalState = { hookRunner: unknown; registry: unknown };

function hookRunnerState(): HookRunnerGlobalState {
  const store = globalThis as Record<symbol, HookRunnerGlobalState | undefined>;
  store[HOOK_RUNNER_STATE_KEY] ??= { hookRunner: null, registry: null };
  return store[HOOK_RUNNER_STATE_KEY];
}

/** The plugin hook runner, as a recording double; no plugin registers hooks unless a test says so. */
function createHookRunnerDouble() {
  return {
    hasHooks: vi.fn<() => boolean>().mockReturnValue(false),
    runBeforeCompaction: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    runAfterCompaction: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
}

let hookRunner: ReturnType<typeof createHookRunnerDouble>;
let previousRunner: unknown;

beforeEach(() => {
  previousRunner = hookRunnerState().hookRunner;
  hookRunner = createHookRunnerDouble();
  hookRunnerState().hookRunner = hookRunner;
});

afterEach(() => {
  hookRunnerState().hookRunner = previousRunner;
  clearInternalHooks();
});

function createContext(config: Record<string, unknown>): EmbeddedPiSubscribeContext {
  return {
    params: {
      runId: "run-engine-compaction",
      session: { messages: [{ role: "user" }], sessionFile: SESSION_FILE },
      config,
      sessionKey: "agent:main:main",
      sessionId: "session-1",
      agentId: "main",
      onAgentEvent: undefined,
    },
    state: { compactionInFlight: false, pendingCompactionRetry: 0 },
    log: { debug: vi.fn(), warn: vi.fn() },
    incrementCompactionCount: vi.fn(),
    getCompactionCount: () => 0,
  } as unknown as EmbeddedPiSubscribeContext;
}

/** Registers a `compaction:after` listener and returns what it received, once it fired. */
function listen(): { received: () => InternalHookEvent | undefined; done: Promise<void> } {
  let event: InternalHookEvent | undefined;
  let resolve!: () => void;
  const done = new Promise<void>((settle) => {
    resolve = settle;
  });
  registerInternalHook("compaction:after", (fired) => {
    event = fired;
    resolve();
  });
  return { received: () => event, done };
}

const BUDGET_ON = { agents: { defaults: { loop: { contextBudgetTokens: 60_000 } } } };
// Since 07633f79 the loop switches default ON (checkpointTool !== false), so
// "no switches" means both explicitly disabled: budget 0 and checkpoint off.
const BUDGET_OFF = {
  agents: { defaults: { loop: { contextBudgetTokens: 0, checkpointTool: false } } },
};
const CHECKPOINT_ON = { agents: { defaults: { loop: { checkpointTool: true } } } };
const COMPLETED: CompactionEndEvent = {
  type: "compaction_end",
  reason: "threshold",
  result: { summary: "SUMMARY", firstKeptEntryId: "entry-1", tokensBefore: 45_100 },
  aborted: false,
  willRetry: false,
};

describe("the engine's own compaction and the hooks", () => {
  it("tells compaction:after when a compaction finished and the budget is set", async () => {
    const listener = listen();
    handleEngineCompactionEnd(createContext(BUDGET_ON), COMPLETED);
    await listener.done;

    expect(listener.received()).toMatchObject({
      type: "compaction",
      action: "after",
      sessionKey: "agent:main:main",
      context: expect.objectContaining({ sessionFile: SESSION_FILE, agentId: "main" }),
    });
  });

  it("tells compaction:after for the checkpoint tool's compaction under its own switch", async () => {
    const listener = listen();
    handleEngineCompactionEnd(createContext(CHECKPOINT_ON), { ...COMPLETED, reason: "checkpoint" });
    await listener.done;

    expect(listener.received()).toMatchObject({ type: "compaction", action: "after" });
    // A checkpoint with nothing to cut completed nothing and is not told
    const fired = vi.fn();
    registerInternalHook("compaction:after", fired);
    handleEngineCompactionEnd(createContext(CHECKPOINT_ON), {
      ...COMPLETED,
      reason: "checkpoint",
      result: undefined,
    });
    await Promise.resolve();
    expect(fired).not.toHaveBeenCalled();
  });

  it("stays silent without the budget", async () => {
    const fired = vi.fn();
    registerInternalHook("compaction:after", fired);
    handleEngineCompactionEnd(createContext(BUDGET_OFF), COMPLETED);
    handleEngineCompactionStart(createContext(BUDGET_OFF));
    await Promise.resolve();
    expect(fired).not.toHaveBeenCalled();
  });

  it("waits for the retry of an overflow compaction, and says nothing of one that failed", async () => {
    const fired = vi.fn();
    registerInternalHook("compaction:after", fired);
    const ctx = createContext(BUDGET_ON);
    handleEngineCompactionEnd(ctx, { ...COMPLETED, reason: "overflow", willRetry: true });
    handleEngineCompactionEnd(ctx, { ...COMPLETED, result: undefined, errorMessage: "failed" });
    handleEngineCompactionEnd(ctx, { ...COMPLETED, aborted: true });
    await Promise.resolve();
    expect(fired).not.toHaveBeenCalled();
  });

  it("runs before_compaction for the plugins when a compaction starts", () => {
    hookRunner.hasHooks.mockReturnValue(true);
    handleEngineCompactionStart(createContext(BUDGET_ON));
    expect(hookRunner.runBeforeCompaction).toHaveBeenCalledWith(
      { messageCount: 1, messages: [{ role: "user" }], sessionFile: SESSION_FILE },
      { sessionKey: "agent:main:main" },
    );
    hookRunner.runBeforeCompaction.mockClear();
    handleEngineCompactionStart(createContext(BUDGET_OFF));
    expect(hookRunner.runBeforeCompaction).not.toHaveBeenCalled();
  });

  it("runs after_compaction for the plugins once a compaction finished", async () => {
    hookRunner.hasHooks.mockReturnValue(true);
    handleEngineCompactionEnd(createContext(BUDGET_ON), COMPLETED);
    await Promise.resolve();

    expect(hookRunner.runAfterCompaction).toHaveBeenCalledWith(
      { messageCount: 1, compactedCount: 0, sessionFile: SESSION_FILE },
      { sessionKey: "agent:main:main" },
    );
  });
});

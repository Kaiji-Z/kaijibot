import { randomUUID } from "node:crypto";

// The question side of ask_user (spec §8.8). The manager holds the open questions the
// agent's tool registered, resolves their waiters on answer / timeout / cancel, and pushes
// every state change through the attention registry — the registry is the broadcast source
// (its onChange feeds attention.changed), so attention.list and every client see the item.

export type QuestionWaitOutcome =
  | { status: "answered"; answer: string }
  | { status: "timeout" }
  | { status: "cancelled" };

export type QuestionRecord = {
  id: string;
  question: string;
  options?: string[];
  timeoutMinutes: number;
  sessionKey?: string;
  agentId?: string;
  runId?: string;
  createdAtMs: number;
  expiresAtMs: number;
};

export type QuestionAskParams = {
  question: string;
  options?: string[];
  timeoutMinutes?: number;
  sessionKey?: string;
  agentId?: string;
  runId?: string;
};

export const DEFAULT_QUESTION_TIMEOUT_MINUTES = 30;

/** The registry surface the manager writes through (the attention registry implements it). */
export type QuestionAttentionRegistry = {
  upsertQuestion(record: {
    id: string;
    question: string;
    options?: string[];
    agentId?: string;
    createdAtMs?: number;
  }): unknown;
  resolveQuestion(id: string): unknown;
};

export function createQuestionManager(deps: {
  registry: QuestionAttentionRegistry;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const questions = new Map<string, QuestionRecord>();
  const waiters = new Map<string, Set<(outcome: QuestionWaitOutcome) => void>>();
  const timers = new Map<string, NodeJS.Timeout>();

  const clearTimer = (id: string) => {
    const timer = timers.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.delete(id);
    }
  };

  const settle = (id: string, outcome: QuestionWaitOutcome) => {
    const record = questions.get(id);
    if (!record) {
      return;
    }
    clearTimer(id);
    questions.delete(id);
    const waiting = waiters.get(id);
    waiters.delete(id);
    if (waiting) {
      for (const resolve of waiting) {
        resolve(outcome);
      }
    }
    deps.registry.resolveQuestion(id);
  };

  return {
    /** Registers the question, announces it, arms the timeout sweep. */
    ask(params: QuestionAskParams): QuestionRecord {
      const timeoutMinutes = params.timeoutMinutes ?? DEFAULT_QUESTION_TIMEOUT_MINUTES;
      const createdAtMs = now();
      const record: QuestionRecord = {
        id: `question:${randomUUID()}`,
        question: params.question,
        ...(params.options && params.options.length > 0 ? { options: params.options } : {}),
        timeoutMinutes,
        ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
        ...(params.agentId ? { agentId: params.agentId } : {}),
        ...(params.runId ? { runId: params.runId } : {}),
        createdAtMs,
        expiresAtMs: createdAtMs + timeoutMinutes * 60_000,
      };
      questions.set(record.id, record);
      const timer = setTimeout(
        () => {
          settle(record.id, { status: "timeout" });
        },
        timeoutMinutes * 60_000,
      );
      // A sweep must never keep the process alive on its own.
      timer.unref?.();
      timers.set(record.id, timer);
      deps.registry.upsertQuestion({
        id: record.id,
        question: record.question,
        options: record.options,
        agentId: record.agentId,
        createdAtMs: record.createdAtMs,
      });
      return record;
    },

    /** The operator's answer (§8.8 `question.answer`); resolves the waiter. */
    answer(id: string, answer: string): boolean {
      if (!questions.has(id)) {
        return false;
      }
      settle(id, { status: "answered", answer });
      return true;
    },

    /** The run was stopped (§8.8): settle the item so nothing stays open behind a dead run. */
    cancel(id: string): boolean {
      if (!questions.has(id)) {
        return false;
      }
      settle(id, { status: "cancelled" });
      return true;
    },

    /** The tool's long wait (§8.8 `question.wait`); rejects when the id is unknown. */
    wait(id: string, timeoutMs: number): Promise<QuestionWaitOutcome> {
      if (!questions.has(id)) {
        return Promise.reject(new Error("question expired or not found"));
      }
      return new Promise<QuestionWaitOutcome>((resolve) => {
        const waiting = waiters.get(id) ?? new Set<(outcome: QuestionWaitOutcome) => void>();
        waiting.add(resolve);
        waiters.set(id, waiting);
        // A wait whose caller gave up must not hold a slot forever.
        setTimeout(() => {
          if (waiters.get(id)?.delete(resolve)) {
            resolve({ status: "timeout" });
          }
        }, timeoutMs).unref?.();
      });
    },

    get(id: string): QuestionRecord | null {
      return questions.get(id) ?? null;
    },

    pendingCount(): number {
      return questions.size;
    },

    dispose(): void {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      questions.clear();
      waiters.clear();
    },
  };
}

export type QuestionManager = ReturnType<typeof createQuestionManager>;

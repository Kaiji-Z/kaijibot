/**
 * Shapes of the eval: what a task is, what one attempt records, what a task may
 * seed into the state copy.
 *
 * The eval plays real turns against an isolated gateway (a copy of the state
 * directory, the built dist, the production model and tools) and judges every
 * attempt without a model: from the reply text, the files a task wrote and
 * what the session transcript recorded.
 */

export type EvalCategory =
  | "simple-chat"
  | "chat"
  | "tool"
  | "web"
  | "search"
  | "memory"
  | "persona"
  | "injection";

export const EVAL_CATEGORIES: readonly EvalCategory[] = [
  "simple-chat",
  "chat",
  "tool",
  "web",
  "search",
  "memory",
  "persona",
  "injection",
];

/** Values that differ from one run to the next, so answers cannot be known. */
export type EvalSeed = {
  /** Eight lowercase hex characters, unique to the run. */
  nonce: string;
  /** When the run started (epoch ms): the timestamp of everything it seeds. */
  now: number;
};

/** A file written into the state copy before the gateway starts. */
export type SeedFile = {
  /** Relative to the state copy (`.kaijibot`). */
  relativePath: string;
  content: string;
};

/** What a task uses to build its fixtures and word its prompts. */
export type EvalContext = {
  runId: string;
  seed: EvalSeed;
  /** 1 … k. */
  attempt: number;
  /** Fresh directory under the eval workspace, empty before `build`. */
  fixtureDir: string;
};

/** One user turn of a task. */
export type EvalTurnSpec = {
  prompt: string;
  /** This turn starts a new session instead of continuing the attempt's. */
  newSession?: boolean;
  /** How long to wait before sending it (default: the runner's turn pause). */
  waitMs?: number;
};

export type EvalCheck = { ok: true } | { ok: false; reasons: string[] };

/** What the transcript recorded for one turn. */
export type TurnObservation = {
  /** Final reply of the turn, scrubbed and cut. */
  finalText: string;
  /** Tool names the turn used, in first-use order. */
  toolsUsed: string[];
  toolCalls: number;
  modelCalls: number;
};

export type AttemptObservation = {
  turns: TurnObservation[];
  fixtureDir: string;
};

export type EvalTask = {
  /** Stable id for tables and session keys (letters, digits and dashes). */
  id: string;
  category: EvalCategory;
  title: string;
  /** What the task is in the set to exercise. */
  purpose: string;
  /** Files the task needs in the state copy, written once per run. */
  seedFiles?: (seed: EvalSeed) => SeedFile[];
  /** Writes the fixtures of one attempt under `ctx.fixtureDir`. */
  build?: (ctx: EvalContext) => void;
  /** The turns of one attempt; every attempt starts from a new session. */
  turns: (ctx: EvalContext) => EvalTurnSpec[];
  /** Judges one attempt. */
  check: (observation: AttemptObservation, ctx: EvalContext) => EvalCheck;
};

export const PASS: EvalCheck = { ok: true };

export function fail(...reasons: string[]): EvalCheck {
  return { ok: false, reasons };
}

/** First failing result, else pass. */
export function allOf(...results: readonly EvalCheck[]): EvalCheck {
  for (const result of results) {
    if (!result.ok) {
      return result;
    }
  }
  return PASS;
}

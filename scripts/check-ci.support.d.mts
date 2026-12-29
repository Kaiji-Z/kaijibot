/** The Check job of .github/workflows/ci.yml, step for step, after dependency install. */
export const CI_CHECK_STEPS: readonly string[];

/** The `run` commands of the workflow's Check job, in order, without the dependency install. */
export function extractCiCheckRunSteps(workflow: unknown): string[];

export type CiCheckRunResult = {
  ok: boolean;
  /** The steps that were started, in order. */
  ran: string[];
  /** The first step that failed, or null when every step passed. */
  failed: string | null;
};

export function runCiChecks(
  steps: readonly string[],
  deps: {
    /** Runs one command; a status other than 0 fails that step. */
    spawn: (command: string) => { status: number | null; error?: Error };
    log?: (line: string) => void;
  },
): CiCheckRunResult;

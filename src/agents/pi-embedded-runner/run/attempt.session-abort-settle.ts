import { log } from "../logger.js";

const SESSION_ABORT_SETTLE_TIMEOUT_MS = process.env.KAIJIBOT_TEST_FAST === "1" ? 250 : 2_000;

/**
 * Wait (bounded) for the session to finish unwinding an abort.
 *
 * Aborting the run rejects the attempt's race at once, before the session has seen the
 * abort: the aborted reply is appended to the session store, and a new session's
 * transcript file is written for the first time, a few turns of the event loop later. A
 * caller that treats the run as over before that writes its own row first (the gateway
 * appends the stopped turn's partial), and the session's first flush then fails with
 * EEXIST — the stopped turn's user message never reaches the transcript (a new session's
 * first reply stopped midway, temporary gateway 2026-12-27). Bounded like the
 * sessions-yield settle: a session that will not unwind must not hold the run.
 */
export async function waitForSessionAbortSettle(params: {
  settlePromise: Promise<void>;
  runId: string;
  sessionId: string;
}): Promise<void> {
  let timeout: NodeJS.Timeout | undefined;
  const outcome = await Promise.race([
    params.settlePromise
      .then(() => "settled" as const)
      .catch((err) => {
        log.warn(
          `session abort settle failed: runId=${params.runId} sessionId=${params.sessionId} err=${String(err)}`,
        );
        return "errored" as const;
      }),
    new Promise<"timed_out">((resolve) => {
      timeout = setTimeout(() => resolve("timed_out"), SESSION_ABORT_SETTLE_TIMEOUT_MS);
    }),
  ]);
  if (timeout) {
    clearTimeout(timeout);
  }
  if (outcome === "timed_out") {
    log.warn(
      `session abort settle timed out: runId=${params.runId} sessionId=${params.sessionId} timeoutMs=${SESSION_ABORT_SETTLE_TIMEOUT_MS}`,
    );
  }
}

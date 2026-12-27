// Which run wrote a transcript row, for the `session.message` mirror the gateway sends its
// subscribers (2026-12-27).
//
// The Control UI shows a reply from two arrivals: the row the engine persisted and the run's
// `chat` final frame. They were paired by words alone, and a final whose words came through
// differently from its row — `**` as `*`, a code fence as one backtick (a phone) — stood beside
// its own row. The mirror now carries `runId`, the same id the run's `chat` frames use, and the
// page pairs by it; a row without one (an older gateway, a row written by no run) still pairs by
// words.

type Params = {
  /** The row about to be mirrored. */
  message: unknown;
  /** The run registered on the row's session right now (`resolveActiveEmbeddedRunId`). */
  activeRunId: string | undefined;
  /** The id the run's `chat` frames carry for `runId`: the chat run registry maps an engine
   *  run id to the client's when they differ, and leaves a `chat.send` run's id as it is. */
  clientRunIdOf: (runId: string) => string;
};

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function resolveSessionMessageRunId(params: Params): string | undefined {
  // An aborted run's partial is the run's own record, and it says so itself: the abort may
  // already have cleared the run when the partial is written, and the next run may be on the
  // session by then.
  const message =
    typeof params.message === "object" && params.message !== null
      ? (params.message as Record<string, unknown>)
      : undefined;
  const abort =
    typeof message?.kaijibotAbort === "object" && message.kaijibotAbort !== null
      ? (message.kaijibotAbort as Record<string, unknown>)
      : undefined;
  const runId = nonEmptyString(abort?.runId) ?? params.activeRunId;
  return runId ? params.clientRunIdOf(runId) : undefined;
}

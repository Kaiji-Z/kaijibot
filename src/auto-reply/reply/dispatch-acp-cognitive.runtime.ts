import type { AfterTurnDeps, AfterTurnRecord } from "../../cognitive/entry/after-turn.js";

let afterTurnRuntimePromise: Promise<typeof import("../../cognitive/entry/after-turn.js")> | null =
  null;

/**
 * What a finished ACP turn teaches the cognitive layer — the same entry the embedded loop's
 * turn goes through (`src/cognitive/entry/after-turn.ts`), loaded when a turn is first handed
 * over, so the dispatcher's own import graph carries none of the cognitive layer.
 */
export async function fireAfterTurn(record: AfterTurnRecord, deps?: AfterTurnDeps): Promise<void> {
  afterTurnRuntimePromise ??= import("../../cognitive/entry/after-turn.js");
  (await afterTurnRuntimePromise).fireAfterTurn(record, deps);
}

import { Type } from "typebox";
import { REQUIRED_SUMMARY_SECTIONS } from "../pi-hooks/compaction-safeguard-quality.js";
import type { AnyAgentTool } from "./common.js";
import { textResult } from "./common.js";

/**
 * `agents.defaults.loop.checkpointTool`: a tool with which the agent compacts
 * the context in the middle of a long task. The call only asks for it; the
 * engine summarizes the session between this step and the next, with the
 * instructions below, and the loop continues from the summary. A compaction
 * with nothing to cut is skipped there, and the loop goes on as it was.
 */

/** What the checkpoint's summary is asked for: the safeguard's five sections. */
export const CHECKPOINT_INSTRUCTIONS = [
  "This is a checkpoint the agent asked for in the middle of its work. Write the summary in exactly these five sections, in this order:",
  ...REQUIRED_SUMMARY_SECTIONS.map((heading) => `- ${heading}`),
  "For ## Exact identifiers, preserve literal values exactly as seen (IDs, URLs, file paths, ports, hashes, dates, times).",
  "Keep the task in progress and its next steps ahead of older history: the agent continues its work from this summary.",
].join("\n");

const CheckpointSchema = Type.Object({}, { description: "No parameters." });

export function createCheckpointTool(deps: {
  /** Receives the instructions of the compaction to run after this step. */
  requestCheckpoint: (instructions: string) => void;
}): AnyAgentTool {
  return {
    name: "checkpoint",
    label: "Checkpoint",
    description:
      "Compact the context now, in the middle of a long task, and continue from a structured summary " +
      "(decisions, open TODOs, constraints, pending user asks, exact identifiers). " +
      "Call it at a milestone once the history has grown; you go on from the summary with nothing else changed.",
    parameters: CheckpointSchema,
    async execute() {
      deps.requestCheckpoint(CHECKPOINT_INSTRUCTIONS);
      return textResult(
        "Checkpoint taken: the history before this step is summarized now. Continue the task from where you are.",
        { status: "requested" },
      );
    },
  };
}

import { describe, expect, it } from "vitest";
import { createCheckpointTool, CHECKPOINT_INSTRUCTIONS } from "./checkpoint-tool.js";

describe("the checkpoint tool", () => {
  it("asks for the compaction and reports that the loop goes on", async () => {
    const requested: string[] = [];
    const tool = createCheckpointTool({
      requestCheckpoint: (instructions) => {
        requested.push(instructions);
      },
    });

    const result = await tool.execute("call-1", {});

    expect(tool.name).toBe("checkpoint");
    expect(requested).toEqual([CHECKPOINT_INSTRUCTIONS]);
    expect(result?.content).toEqual([
      {
        type: "text",
        text: "Checkpoint taken: the history before this step is summarized now. Continue the task from where you are.",
      },
    ]);
  });

  it("asks for the safeguard's five sections", () => {
    for (const heading of [
      "## Decisions",
      "## Open TODOs",
      "## Constraints/Rules",
      "## Pending user asks",
      "## Exact identifiers",
    ]) {
      expect(CHECKPOINT_INSTRUCTIONS).toContain(`- ${heading}`);
    }
    expect(CHECKPOINT_INSTRUCTIONS.indexOf("## Decisions")).toBeLessThan(
      CHECKPOINT_INSTRUCTIONS.indexOf("## Exact identifiers"),
    );
  });
});

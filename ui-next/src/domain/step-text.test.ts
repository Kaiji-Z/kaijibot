import { describe, expect, it } from "vitest";
import { stepTextForStep, toolTextOf } from "./step-text.ts";
import type { StepView } from "./types.ts";

// Appendix B: every tool name one case, plus the unknown fallback; the stream rows (thinking,
// assistant, compaction, plan, patch) beat an item title; an item with a title shows it directly.

const step = (over: Partial<StepView> = {}): StepView => ({
  id: "tool:call_1",
  kind: "tool",
  startedAt: 1,
  status: "running",
  ...over,
});

describe("stepTextForStep", () => {
  it("the stream kinds map before anything else", () => {
    expect(stepTextForStep(step({ kind: "thinking" }))).toEqual({
      type: "i18n",
      key: "step.thinking",
    });
    expect(stepTextForStep(step({ kind: "text" }))).toEqual({ type: "i18n", key: "step.reply" });
    expect(stepTextForStep(step({ kind: "compaction" }))).toEqual({
      type: "i18n",
      key: "step.compaction",
    });
    expect(stepTextForStep(step({ kind: "plan" }))).toEqual({ type: "i18n", key: "step.plan" });
    expect(
      stepTextForStep(step({ kind: "patch", title: "ignored", target: "src/a.ts, src/b.ts" })),
    ).toEqual({
      type: "i18n",
      key: "step.patch",
      target: "src/a.ts, src/b.ts",
    });
  });

  it("an item with a title shows the title directly (no i18n)", () => {
    expect(stepTextForStep(step({ title: "exec print text, `echo hi`" }))).toEqual({
      type: "raw",
      text: "exec print text, `echo hi`",
    });
  });

  it("every known tool maps to its key with the object extracted", () => {
    expect(stepTextForStep(step({ toolName: "exec", target: "node bench.mjs\n--watch" }))).toEqual({
      type: "i18n",
      key: "step.tool.exec",
      target: "node bench.mjs",
    });
    const execLong = stepTextForStep(step({ toolName: "exec", target: "x".repeat(60) }));
    expect(execLong.type === "i18n" && execLong.target).toHaveLength(40);
    expect(stepTextForStep(step({ toolName: "process" }))).toEqual({
      type: "i18n",
      key: "step.tool.process",
    });
    expect(
      stepTextForStep(step({ toolName: "browser", target: "https://example.com/a?b" })),
    ).toEqual({
      type: "i18n",
      key: "step.tool.browser",
      target: "example.com",
    });
    expect(stepTextForStep(step({ toolName: "web_search", target: "gateway slow" }))).toEqual({
      type: "i18n",
      key: "step.tool.search",
      target: "gateway slow",
    });
    expect(stepTextForStep(step({ toolName: "web_fetch", target: "example.com/doc" }))).toEqual({
      type: "i18n",
      key: "step.tool.fetch",
      target: "example.com",
    });
    const spawn = stepTextForStep(
      step({ toolName: "sessions_spawn", target: "查日志".repeat(30) }),
    );
    expect(spawn.type === "i18n" && spawn.target).toHaveLength(40);
    expect(
      stepTextForStep(step({ toolName: "sessions_send", target: "agent:writer:main" })),
    ).toEqual({
      type: "i18n",
      key: "step.tool.send",
      target: "main",
    });
    expect(stepTextForStep(step({ toolName: "image_generate" }))).toEqual({
      type: "i18n",
      key: "step.tool.image",
    });
    expect(stepTextForStep(step({ toolName: "canvas" }))).toEqual({
      type: "i18n",
      key: "step.tool.canvas",
    });
    expect(stepTextForStep(step({ toolName: "cron" }))).toEqual({
      type: "i18n",
      key: "step.tool.cron",
    });
    expect(stepTextForStep(step({ toolName: "tts" }))).toEqual({
      type: "i18n",
      key: "step.tool.tts",
    });
    expect(stepTextForStep(step({ toolName: "pdf", target: "/tmp/report.pdf" }))).toEqual({
      type: "i18n",
      key: "step.tool.pdf",
      target: "report.pdf",
    });
    expect(stepTextForStep(step({ toolName: "read", target: "src/gateway/x.ts" }))).toEqual({
      type: "i18n",
      key: "step.tool.read",
      target: "x.ts",
    });
    expect(stepTextForStep(step({ toolName: "write", target: "src/a.ts" }))).toEqual({
      type: "i18n",
      key: "step.tool.write",
      target: "a.ts",
    });
    expect(stepTextForStep(step({ toolName: "edit", target: "C:\\w\\b.ts" }))).toEqual({
      type: "i18n",
      key: "step.tool.edit",
      target: "b.ts",
    });
  });

  it("an unknown tool falls back to step.tool.unknown with the tool name", () => {
    expect(stepTextForStep(step({ toolName: "matter_bridge" }))).toEqual({
      type: "i18n",
      key: "step.tool.unknown",
      target: "matter_bridge",
    });
    expect(stepTextForStep(step({ toolName: undefined }))).toEqual({
      type: "i18n",
      key: "step.tool.unknown",
    });
  });
});

// Spec §14.5: a work block read off the rows words each tool call from the call itself, with a
// verb that says what it was (the row's own marker says whether it is still going).
describe("toolTextOf", () => {
  it("the line names what the call did, from its own arguments", () => {
    expect(toolTextOf("read", { path: "docs/release.md", limit: 5 })).toEqual({
      type: "i18n",
      key: "work.verbRead",
      target: "release.md",
    });
    expect(toolTextOf("exec", { command: "pnpm test src/a.test.ts\n--watch" })).toEqual({
      type: "i18n",
      key: "work.verbExec",
      target: "pnpm test src/a.test.ts",
    });
    expect(toolTextOf("web_search", { query: "glm-5.3" })).toEqual({
      type: "i18n",
      key: "work.verbSearch",
      target: "glm-5.3",
    });
    expect(toolTextOf("sessions_send", { sessionKey: "agent:writer:main", message: "hi" })).toEqual(
      { type: "i18n", key: "work.verbSend", target: "main" },
    );
    expect(toolTextOf("write", { path: "src\\a.ts", content: "x" })).toEqual({
      type: "i18n",
      key: "work.verbWrite",
      target: "a.ts",
    });
  });

  it("without an argument to name, or with none known, the verb stands alone", () => {
    expect(toolTextOf("read", {})).toEqual({ type: "i18n", key: "work.verbRead" });
    expect(toolTextOf("read", null)).toEqual({ type: "i18n", key: "work.verbRead" });
    expect(toolTextOf("image_generate", { prompt: "a cat" })).toEqual({
      type: "i18n",
      key: "work.verbImage",
    });
  });

  it("a tool the table does not know is named itself", () => {
    expect(toolTextOf("matter_bridge", { a: 1 })).toEqual({
      type: "i18n",
      key: "work.verbUnknown",
      target: "matter_bridge",
    });
    expect(toolTextOf("", null)).toEqual({ type: "i18n", key: "work.verbUnknown" });
  });
});

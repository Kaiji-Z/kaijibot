// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunView } from "../../../domain/types.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import type { GatewayFrame } from "../../../gateway/frames.ts";
import { i18n } from "../../../i18n/index.ts";
import { applyBotsFrame, EMPTY_BOTS_STATE } from "../../../state/botsStore.ts";
import errorDoc from "../../../test-fixtures/frames/error.json" with { type: "json" };
import toolDoc from "../../../test-fixtures/frames/tool.json" with { type: "json" };
import { RunActivity } from "./RunActivity.tsx";

// T2.6 acceptance: the recorded fixtures replay through the same fold the app runs; the block
// folds to the summary line, expands into step rows with input/output detail, and a failed run
// gets the recovery card whose 重试 re-sends the last user message verbatim.

type FrameDoc = { frames: GatewayFrame[] };

function replay(doc: unknown, pick: "tool" | "failed"): RunView {
  let state = EMPTY_BOTS_STATE;
  for (const frame of (doc as FrameDoc).frames) {
    state = applyBotsFrame(state, frame);
  }
  const runs = Object.values(state.runs);
  const run =
    pick === "tool"
      ? runs.find((entry) => entry.steps.length > 0)
      : runs.find((entry) => entry.state === "failed");
  if (!run) {
    throw new Error("fixture produced no matching run");
  }
  return run;
}

const entryOf = (run: RunView, final = "输出是：`hi`") => ({
  kind: "activity" as const,
  runId: run.runId,
  run,
  final,
});

const toolFrames = (toolDoc as FrameDoc).frames.filter(
  (frame) =>
    frame.event === "agent" && (frame.payload as { stream?: string }).stream === "command_output",
);

beforeEach(async () => {
  await i18n.setLocale("zh-CN");
});

afterEach(() => {
  cleanup();
});

describe("RunActivity (tool.json replay)", () => {
  it("folds to the one-line summary; expanding shows the step rows", () => {
    const run = replay(toolDoc, "tool");
    render(<RunActivity entry={entryOf(run)} />);
    const toggle = screen.getByTestId("activity-toggle");
    expect(toggle.textContent).toContain("运行了 1 条命令");
    expect(screen.queryByTestId("run-steps")).toBeNull();
    fireEvent.click(toggle);
    const steps = screen.getAllByTestId("run-step");
    expect(steps.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("run-steps").textContent).toContain("echo hi");
  });

  it("a step's detail shows its input and, via the bus buffer, its output", async () => {
    const run = replay(toolDoc, "tool");
    render(<RunActivity entry={entryOf(run)} />);
    fireEvent.click(screen.getByTestId("activity-toggle"));
    fireEvent.click(screen.getAllByTestId("run-step")[0]!.querySelector("button")!);
    // The command_output deltas stream through the bus into the component's local buffer.
    act(() => {
      for (const frame of toolFrames) {
        gatewayEventBus.emit(frame);
      }
    });
    await waitFor(() => {
      expect(screen.getByTestId("run-step-detail").textContent).toContain("hi");
    });
  });

  it("an aborted run keeps its text and marks the block 已停止", () => {
    const run = replay(toolDoc, "tool");
    render(<RunActivity entry={entryOf({ ...run, state: "aborted" })} />);
    expect(screen.getByTestId("activity-toggle").textContent).toContain("已停止");
    expect(screen.getByTestId("activity-final").textContent).toContain("hi");
  });
});

describe("RunActivity (error.json replay)", () => {
  it("shows the recovery card; 重试 re-sends the given message verbatim", () => {
    const run = replay(errorDoc, "failed");
    const onRetry = vi.fn();
    render(
      <RunActivity
        entry={entryOf(run, "")}
        retry={{ text: "帮我看一下网关为什么慢" }}
        onRetry={onRetry}
      />,
    );
    const card = screen.getByTestId("run-error-card");
    expect(card.textContent).toContain("出错了");
    fireEvent.click(screen.getByTestId("run-retry"));
    expect(onRetry).toHaveBeenCalledWith("帮我看一下网关为什么慢");
  });

  it("without a retryable last message there is no 重试, but 复制错误 stays", async () => {
    const run = replay(errorDoc, "failed");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
    render(<RunActivity entry={entryOf(run, "")} />);
    expect(screen.queryByTestId("run-retry")).toBeNull();
    fireEvent.click(screen.getByTestId("run-copy-error"));
    await waitFor(() => {
      expect(screen.getByTestId("run-copy-error").textContent).toContain("已复制");
    });
  });
});

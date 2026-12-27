// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunView } from "../../../domain/types.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import type { GatewayFrame } from "../../../gateway/frames.ts";
import { i18n } from "../../../i18n/index.ts";
import { applyBotsFrame, EMPTY_BOTS_STATE } from "../../../state/botsStore.ts";
import { useConnectionStore } from "../../../state/connectionStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores } from "../../../state/stores.ts";
import errorDoc from "../../../test-fixtures/frames/error.json" with { type: "json" };
import toolDoc from "../../../test-fixtures/frames/tool.json" with { type: "json" };
import { RunActivity } from "./RunActivity.tsx";

// T2.6 acceptance: the recorded fixtures replay through the same fold the app runs; the block
// folds to the summary line, expands into step rows with input/output detail, and a failed run
// gets the recovery card whose 重试 re-sends the last user message verbatim. The block reads
// the bots store for the spawn step's target-bot avatar (§7.4), so tests render inside a
// provider whose store knows main and writer.

function renderWithStores(ui: React.ReactElement) {
  const stores = createAppStores();
  stores.bots.getState().agentList({
    bots: [
      { id: "main", name: "main" },
      { id: "writer", name: "writer" },
    ],
    defaultId: "main",
  });
  return render(<StoresProvider value={stores}>{ui}</StoresProvider>);
}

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
  // A running turn is only ever seen over a live link, and the thought in progress stands in
  // only while the link is up (2026-12-27).
  act(() => {
    useConnectionStore.getState().connected({
      type: "hello-ok",
      protocol: 3,
      server: { version: "2026.12.17" },
      features: { methods: [], events: [] },
    });
  });
});

afterEach(() => {
  cleanup();
  useConnectionStore.getState().reset();
});

describe("RunActivity (tool.json replay)", () => {
  it("folds to the one-line summary; expanding shows the step rows", () => {
    const run = replay(toolDoc, "tool");
    renderWithStores(<RunActivity entry={entryOf(run)} />);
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
    renderWithStores(<RunActivity entry={entryOf(run)} />);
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

  it("a block's final answer offers its own words to copy, like any reply (2026-12-27)", async () => {
    const write = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: write },
      configurable: true,
    });
    try {
      const run = replay(toolDoc, "tool");
      renderWithStores(<RunActivity entry={entryOf(run)} />);
      fireEvent.click(screen.getByTestId("activity-copy"));
      await waitFor(() => {
        expect(write).toHaveBeenCalledWith("输出是：`hi`");
      });
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("an aborted run keeps its text and marks the block 已停止", () => {
    const run = replay(toolDoc, "tool");
    renderWithStores(<RunActivity entry={entryOf({ ...run, state: "aborted" })} />);
    expect(screen.getByTestId("activity-toggle").textContent).toContain("已停止");
    expect(screen.getByTestId("activity-final").textContent).toContain("hi");
  });
});

describe("RunActivity (error.json replay)", () => {
  it("shows the recovery card; 重试 re-sends the given message verbatim", () => {
    const run = replay(errorDoc, "failed");
    const onRetry = vi.fn();
    renderWithStores(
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
    renderWithStores(<RunActivity entry={entryOf(run, "")} />);
    expect(screen.queryByTestId("run-retry")).toBeNull();
    fireEvent.click(screen.getByTestId("run-copy-error"));
    await waitFor(() => {
      expect(screen.getByTestId("run-copy-error").textContent).toContain("已复制");
    });
  });

  it("a policy-refused cross-bot spawn gets the hint card under its step (§7.4)", async () => {
    const refused = replay(toolDoc, "tool");
    const withSpawn: RunView = {
      ...refused,
      botId: "main",
      steps: [
        {
          id: "tool:call-spawn",
          kind: "tool",
          toolName: "sessions_spawn",
          startedAt: 1,
          status: "error",
          isError: true,
        },
        ...refused.steps,
      ],
    };
    renderWithStores(<RunActivity entry={entryOf(withSpawn, "")} />);
    fireEvent.click(screen.getByTestId("activity-toggle"));
    expect(screen.queryByTestId("spawn-refused-card")).toBeNull();
    // The refusal surfaces in the tool output through the bus (command_output deltas).
    act(() => {
      gatewayEventBus.emit({
        type: "event",
        event: "agent",
        payload: {
          runId: withSpawn.runId,
          stream: "command_output",
          sessionKey: withSpawn.sessionKey,
          ts: 2,
          data: {
            toolCallId: "call-spawn",
            output:
              '{ "status": "forbidden", "error": "agentId is not allowed for sessions_spawn (allowed: none)" }',
          },
        },
      } as GatewayFrame);
    });
    await waitFor(() => {
      expect(screen.getByTestId("spawn-refused-card")).toBeDefined();
    });
    expect(screen.getByTestId("spawn-refused-card").textContent).toContain("没被允许");
    expect(screen.getByTestId("spawn-refused-open")).toBeDefined();
  });
});

describe("RunActivity (the thought in progress)", () => {
  it("counts every character the thought streamed while the page holds only its tail", async () => {
    // The live buffer keeps a thought's last 4,000 characters (spec §5.11: the buffer stays
    // bounded). The row's count used to be that buffer's own length, so 「思考中」 read 4000 字
    // from then on and the thought looked stuck (reported 2026-12-25) while the model went on.
    const run = replay(toolDoc, "tool");
    renderWithStores(<RunActivity entry={entryOf({ ...run, state: "running" })} />);
    act(() => {
      for (let index = 0; index < 50; index += 1) {
        gatewayEventBus.emit({
          type: "event",
          event: "agent",
          payload: {
            runId: run.runId,
            stream: "thinking",
            sessionKey: run.sessionKey,
            ts: index,
            data: { delta: "想".repeat(100) },
          },
        } as GatewayFrame);
      }
    });
    const row = screen.getByTestId("run-thinking");
    await waitFor(() => {
      expect(row.textContent).toContain("5000 字");
    });
    // What opens is the window, and it says so.
    fireEvent.click(screen.getByTestId("run-thinking-toggle"));
    expect(screen.getByTestId("run-thinking-text").textContent).toHaveLength(4000);
    expect(screen.getByTestId("run-thinking-tail-note").textContent).toContain("4000");
  });
});

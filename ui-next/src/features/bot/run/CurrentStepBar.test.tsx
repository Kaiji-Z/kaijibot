// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunView } from "../../../domain/types.ts";
import { i18n } from "../../../i18n/index.ts";
import { CurrentStepBar } from "./CurrentStepBar.tsx";

// §5.11's current-step bar: running shows the live step line, elapsed time and a two-tap stop;
// the waiting state (等你批准 / 等你回答) keeps the same two-tap stop — a waiting run is still
// stoppable (§8.8's stop-while-asking loop).

const run = (over: Partial<RunView> = {}): RunView => ({
  runId: "r1",
  sessionKey: "agent:main:main",
  startedAt: Date.now() - 65_000,
  state: "running",
  steps: [
    {
      id: "tool:call_1",
      kind: "tool",
      toolName: "exec",
      title: "exec print text, `echo hi`",
      startedAt: Date.now() - 60_000,
      status: "running",
    },
  ],
  children: [],
  ...over,
});

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
});

describe("CurrentStepBar", () => {
  it("running: the live step line, the elapsed time and the two-tap stop", () => {
    const onStop = vi.fn();
    render(<CurrentStepBar run={run()} mode="working" onStop={onStop} />);
    const bar = screen.getByTestId("current-step-bar");
    expect(bar.getAttribute("data-mode")).toBe("working");
    expect(bar.textContent).toContain("echo hi");
    expect(bar.textContent).toContain("m"); // the elapsed time renders (65 s → 1 m …)
    fireEvent.click(screen.getByTestId("bar-stop"));
    expect(onStop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("bar-stop-confirm"));
    expect(onStop).toHaveBeenCalledTimes(1);
    // Arming again needs a fresh click after cancel.
    fireEvent.click(screen.getByTestId("bar-stop-cancel"));
    expect(screen.getByTestId("bar-stop")).toBeDefined();
  });

  it("waiting: the 等你批准 wording with the two-tap stop still available", () => {
    const onStop = vi.fn();
    render(<CurrentStepBar run={run()} mode="waiting" onStop={onStop} />);
    const bar = screen.getByTestId("current-step-bar");
    expect(bar.getAttribute("data-mode")).toBe("waiting");
    expect(bar.textContent).toContain("Waiting for you");
    fireEvent.click(screen.getByTestId("bar-stop"));
    expect(onStop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("bar-stop-confirm"));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

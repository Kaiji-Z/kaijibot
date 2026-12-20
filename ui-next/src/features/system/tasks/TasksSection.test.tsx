// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=tasks"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { TasksSection } from "./TasksSection.tsx";

// T5.2: the tasks section — the snapshot list with the includeFinished toggle (the toggle's
// includeFinished rides the tasks.list params), and the detail trail from tasks.get.

let lastListParams: Record<string, unknown> | undefined;

const responders = (): Record<string, Responder> => ({
  "tasks.list": (params) => {
    lastListParams = params;
    return {
      tasks: [
        {
          id: "t1",
          agentId: "main",
          userId: "operator",
          goal: "整理周报",
          status: "running",
          usedSteps: 2,
          maxSteps: 8,
          updatedAt: Date.now() - 60_000,
        },
        {
          id: "t2",
          agentId: "writer",
          userId: "ou_1",
          goal: "起草发布说明",
          status: "done",
          usedSteps: 5,
          maxSteps: 5,
          updatedAt: Date.now() - 7_200_000,
          parentTaskId: "t1",
        },
      ],
    };
  },
  "tasks.get": (params) => ({
    task: {
      id: params?.taskId,
      agentId: "main",
      userId: params?.userId,
      goal: "整理周报",
      status: "running",
      usedSteps: 2,
      maxSteps: 8,
      updatedAt: Date.now() - 60_000,
      budget: { usedSteps: 2, maxSteps: 8 },
      origin: "chat",
      steps: [
        { index: 1, startedAt: Date.now() - 50_000, summary: "读了三个文件", status: "ok" },
        { index: 2, startedAt: Date.now() - 20_000, summary: "整理要点", status: "ok" },
      ],
      subtaskResults: [
        {
          taskId: "t2",
          agentId: "writer",
          goal: "起草发布说明",
          status: "done",
          result: "草稿好了",
        },
      ],
      result: "还差最后一节",
    },
  }),
});

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

describe("TasksSection", () => {
  it("renders the task cards and opens the detail trail via tasks.get", async () => {
    rig = await SystemRig.start(responders());
    render(<TasksSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("tasks-card-t1")).toBeDefined();
    });
    expect(screen.getByTestId("tasks-card-t2").textContent).toContain("subtask");
    fireEvent.click(screen.getByTestId("tasks-card-t1"));
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("tasks-detail")).toBeDefined();
    });
    expect(screen.getByTestId("tasks-detail").textContent).toContain("读了三个文件");
    expect(screen.getByTestId("tasks-subtasks").textContent).toContain("草稿好了");
    expect(screen.getByTestId("tasks-result").textContent).toContain("还差最后一节");
    expect(rig.frames("tasks.get").at(-1)?.params).toEqual({ taskId: "t1", userId: "operator" });

    fireEvent.click(screen.getByTestId("tasks-include-finished"));
    await rig.settle();
    expect(lastListParams?.includeFinished).toBe(true);
  });
});

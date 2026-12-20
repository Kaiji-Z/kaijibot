// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=dialogues"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { DialoguesSection } from "./DialoguesSection.tsx";

// T5.3 acceptance for 系统 › 对话日志: files grouped per agent from dialogues.list, a click
// loads the file body through dialogues.get, clicking again collapses it, and Refresh
// re-requests the list. Clicks answer follow-up frames inside the wait.

const responders = (): Record<string, Responder> => ({
  "dialogues.list": () => ({
    agents: [
      {
        agentId: "main",
        workspace: "/ws/main",
        dialogues: [
          { filename: "2026-12-20_1015.jsonl", date: "2026-12-20", time: "10:15", size: 2048 },
          { filename: "2026-12-19_0900.jsonl", date: "2026-12-19", time: "09:00", size: 512 },
        ],
      },
      {
        agentId: "writer",
        workspace: "/ws/writer",
        dialogues: [],
      },
    ],
  }),
  "dialogues.get": (params) => ({
    content: `# session ${String(params?.filename ?? "")}\nuser: hello`,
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

const waitAnswered = async (check: () => void): Promise<void> => {
  await waitFor(async () => {
    await rig.answerAll();
    check();
  });
};

describe("DialoguesSection", () => {
  it("groups files per agent and loads a file body on click", async () => {
    rig = await SystemRig.start(responders());
    render(<DialoguesSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getAllByTestId("dialogues-group").length).toBe(1);
    });
    expect(screen.getByTestId("system-dialogues").textContent).toContain("/ws/main");
    expect(screen.getByTestId("system-dialogues").textContent).toContain("2.0 KB");

    const files = screen.getAllByTestId("dialogues-file");
    expect(files.length).toBe(2);
    fireEvent.click(files[0]);
    await waitAnswered(() => {
      expect(screen.getByTestId("dialogues-content")).toBeDefined();
    });
    expect(rig.frames("dialogues.get").at(-1)?.params).toEqual({
      agentId: "main",
      filename: "2026-12-20_1015.jsonl",
    });
    expect(screen.getByTestId("dialogues-content").textContent).toContain("user: hello");

    // Clicking the same file collapses it again.
    fireEvent.click(screen.getAllByTestId("dialogues-file")[0]);
    await waitFor(() => {
      expect(screen.queryByTestId("dialogues-content")).toBeNull();
    });
  });

  it("refresh re-requests the list and keeps the empty state honest", async () => {
    rig = await SystemRig.start({
      "dialogues.list": () => ({ agents: [{ agentId: "main", dialogues: [] }] }),
    });
    render(<DialoguesSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("dialogues-empty")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("dialogues-refresh"));
    await waitAnswered(() => {
      expect(rig.frames("dialogues.list").length).toBe(2);
    });
  });
});

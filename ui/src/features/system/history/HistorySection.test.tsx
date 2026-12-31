// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=history"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { HistorySection } from "./HistorySection.tsx";

// T5.4 acceptance for 系统 › 历史: sessions.list drives the list, the search filters it
// client-side, sessions.get loads the preview, delete sits behind a confirm (sessions.delete
// with deleteTranscript:true), and the compaction panel lists checkpoints and puts 分支/恢复
// behind confirms (sessions.compaction.branch/restore). Clicks answer follow-up frames
// inside the wait.

let sessions: Array<Record<string, unknown>>;
let deleted: string[] = [];
let branched: Array<Record<string, unknown>> = [];

const baseSessions = (): Array<Record<string, unknown>> => [
  { key: "agent:main:main", label: "main", updatedAt: 1_700_000_000_000, totalTokens: 4200 },
  { key: "agent:writer:main", displayName: "writer session", updatedAt: 1_700_000_100_000 },
];

const responders = (): Record<string, Responder> => ({
  "sessions.list": () => ({ sessions }),
  "sessions.get": (params) => ({
    messages: [
      { role: "user", content: "hello there" },
      { role: "assistant", content: [{ type: "text", text: "hi, ready to help" }] },
    ],
    key: params?.key,
  }),
  "sessions.delete": (params) => {
    deleted.push(String(params?.key));
    sessions = sessions.filter((row) => row.key !== params?.key);
    return { ok: true };
  },
  "sessions.compaction.list": () => ({
    ok: true,
    key: "agent:main:main",
    checkpoints: [
      {
        checkpointId: "cp-1",
        createdAt: 1_700_000_000_000,
        reason: "pre-compaction",
        tokensBefore: 90_000,
        tokensAfter: 8_000,
        summary: "summarized long build log",
      },
    ],
  }),
  "sessions.compact": (params) => {
    compacted.push(String(params?.key));
    return { compacted: true, result: { tokensBefore: 90_000, tokensAfter: 8_000 } };
  },
  "sessions.compaction.branch": (params) => {
    branched.push({ ...(params as Record<string, unknown>) });
    return { ok: true, sourceKey: params?.key, key: "agent:main:dashboard:branched" };
  },
});

let compacted: string[];

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
  compacted = [];
  deleted = [];
  branched = [];
  sessions = baseSessions();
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

describe("HistorySection", () => {
  it("with no sessions it says so once, and opens no second pane", async () => {
    // 2027-01-01, the 系统 page review: an empty list used to stand beside an empty preview
    // reading 「pick a session on the left」 — two boxes to say there is nothing.
    sessions = [];
    rig = await SystemRig.start(responders());
    render(<HistorySection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("history-empty")).toBeDefined();
    });
    expect(screen.getByTestId("history-empty").textContent).toBe(i18n.t("history.empty"));
    expect(screen.queryByTestId("history-layout")).toBeNull();
    expect(screen.queryByText(/pick a session/i)).toBeNull();
  });

  it("lists sessions, filters them, previews messages and deletes with a confirm", async () => {
    rig = await SystemRig.start(responders());
    render(<HistorySection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("history-row-agent:main:main")).toBeDefined();
    });
    expect(screen.getByTestId("history-row-agent:writer:main").textContent).toContain(
      "writer session",
    );

    fireEvent.change(screen.getByTestId("history-search"), { target: { value: "writer" } });
    await waitFor(() => {
      expect(screen.queryByTestId("history-row-agent:main:main")).toBeNull();
    });
    fireEvent.change(screen.getByTestId("history-search"), { target: { value: "" } });

    fireEvent.click(screen.getByTestId("history-row-agent:main:main"));
    await waitAnswered(() => {
      expect(screen.getByTestId("history-messages").textContent).toContain("hello there");
    });
    expect(rig.frames("sessions.get").at(-1)?.params).toEqual({
      key: "agent:main:main",
      limit: 200,
    });

    fireEvent.click(screen.getByTestId("history-delete"));
    await waitFor(() => {
      expect(screen.getByTestId("history-confirm-delete")).toBeDefined();
    });
    expect(deleted.length).toBe(0);
    fireEvent.click(screen.getByTestId("history-delete-yes"));
    await waitAnswered(() => {
      expect(screen.queryByTestId("history-row-agent:main:main")).toBeNull();
    });
    expect(rig.frames("sessions.delete").at(-1)?.params).toEqual({
      key: "agent:main:main",
      deleteTranscript: true,
    });
  });

  it("lists compaction checkpoints and branches after a confirm", async () => {
    rig = await SystemRig.start(responders());
    render(<HistorySection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("history-row-agent:main:main")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("history-row-agent:main:main"));
    await rig.settle();
    fireEvent.click(screen.getByTestId("history-checkpoints"));
    await waitAnswered(() => {
      expect(screen.getByTestId("history-checkpoints-panel").textContent).toContain(
        "summarized long build log",
      );
    });
    expect(rig.frames("sessions.compaction.list").at(-1)?.params).toEqual({
      key: "agent:main:main",
    });

    fireEvent.click(screen.getByTestId("history-branch-cp-1"));
    await waitFor(() => {
      expect(screen.getByTestId("history-branch-yes")).toBeDefined();
    });
    expect(rig.sentMethods()).not.toContain("sessions.compaction.branch");
    fireEvent.click(screen.getByTestId("history-branch-yes"));
    await waitAnswered(() => {
      expect(screen.getByTestId("system-history").textContent).toContain(
        "agent:main:dashboard:branched",
      );
    });
    expect(rig.frames("sessions.compaction.branch").at(-1)?.params).toEqual({
      key: "agent:main:main",
      checkpointId: "cp-1",
    });
    expect(branched.length).toBe(1);
  });

  it("compacts the selected session through sessions.compact", async () => {
    rig = await SystemRig.start(responders());
    render(<HistorySection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("history-row-agent:main:main")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("history-row-agent:main:main"));
    await rig.settle();
    fireEvent.click(screen.getByTestId("history-compact"));
    await waitAnswered(() => {
      expect(screen.getByTestId("system-history").textContent).toContain("Context compacted");
    });
    expect(compacted).toEqual(["agent:main:main"]);
  });
});

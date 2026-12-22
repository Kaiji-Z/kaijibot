// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=wizard"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { SetupWizard } from "./SetupWizard.tsx";

// T5.8 acceptance, component side: a fresh run walks note → select → done with every step
// answered through wizard.next; 后退 cancels the session, restarts the wizard and replays the
// prior answers by position; a stored sessionId resumes via wizard.status + wizard.next
// without an answer; cancel clears the local storage and tells the gateway; text steps
// prefill, hide sensitive input and refuse empty submits.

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

const NOTE_STEP = {
  id: "n1",
  type: "note" as const,
  title: "Welcome",
  message: "Let's set things up.",
};
const SELECT_STEP = {
  id: "s1",
  type: "select" as const,
  message: "Pick one",
  options: [
    { value: "a", label: "Option A" },
    { value: "b", label: "Option B" },
  ],
};

/** A scripted runner: every wizard.next without an answer returns the cursor step; with an
 * answer it advances. start hands out fresh session ids. */
function scriptedFlow(steps: Array<Record<string, unknown>>): {
  responders: Record<string, Responder>;
  starts: () => number;
} {
  let sessionCounter = 0;
  let cursor = 0;
  return {
    responders: {
      "wizard.start": () => {
        sessionCounter += 1;
        cursor = 0;
        const step = steps[cursor];
        return step
          ? { sessionId: `s${sessionCounter}`, done: false, step, status: "running" }
          : { sessionId: `s${sessionCounter}`, done: true, status: "done" };
      },
      "wizard.next": (params) => {
        const answer = (params as { answer?: { stepId?: string } }).answer;
        if (answer) {
          cursor += 1;
        }
        const step = steps[cursor];
        if (!step) {
          return { done: true, status: "done" };
        }
        return { done: false, step, status: "running" };
      },
      "wizard.status": () => ({ status: "running" }),
      "wizard.cancel": () => ({ status: "cancelled" }),
    },
    starts: () => sessionCounter,
  };
}

describe("SetupWizard", () => {
  it("walks note → select → done answering every step through wizard.next", async () => {
    const flow = scriptedFlow([NOTE_STEP, SELECT_STEP]);
    rig = await SystemRig.start(flow.responders);
    render(<SetupWizard open onClose={() => {}} />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("wizard-begin")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("wizard-begin"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-step")).toBeDefined();
    });
    expect(rig.frames("wizard.start").at(-1)?.params).toEqual({ mode: "local" });
    // The note step: 继续 answers with a value (the server ignores it but the step must be
    // answered or wizard.next returns the same step forever).
    fireEvent.click(screen.getByTestId("wizard-note-ok"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-option-1")).toBeDefined();
    });
    expect(rig.frames("wizard.next").at(-1)?.params?.answer).toEqual({ stepId: "n1", value: true });
    fireEvent.click(screen.getByTestId("wizard-option-1"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-done")).toBeDefined();
    });
    expect(rig.frames("wizard.next").at(-1)?.params?.answer).toEqual({ stepId: "s1", value: "b" });
  });

  it("backs off one step by cancelling and replaying the earlier answers", async () => {
    const flow = scriptedFlow([NOTE_STEP, SELECT_STEP]);
    rig = await SystemRig.start(flow.responders);
    render(<SetupWizard open onClose={() => {}} />);
    await rig.settle();
    fireEvent.click(screen.getByTestId("wizard-begin"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-note-ok")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("wizard-note-ok"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-option-0")).toBeDefined();
    });
    // Back from the select: the note must come back and the journal drops the note answer.
    fireEvent.click(screen.getByTestId("wizard-back"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-note-ok")).toBeDefined();
    });
    expect(rig.frames("wizard.cancel").length).toBeGreaterThanOrEqual(1);
    expect(flow.starts()).toBe(2);
    // Back from the first answered step replays nothing — the note comes back unanswered.
    const answers = rig.frames("wizard.next").filter((frame) => frame.params?.answer);
    expect(answers.length).toBe(1);
    expect((screen.getByTestId("wizard-back") as HTMLButtonElement).disabled).toBe(true);
  });

  it("resumes a stored session via wizard.status without calling wizard.start", async () => {
    rig = await SystemRig.start(scriptedFlow([SELECT_STEP]).responders);
    window.localStorage.setItem(
      "kaijibot.control.wizard-session.v1",
      JSON.stringify({ sessionId: "s9", journal: [{ stepId: "n0", value: true }] }),
    );
    render(<SetupWizard open onClose={() => {}} />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("wizard-option-0")).toBeDefined();
    });
    expect(rig.frames("wizard.status").at(-1)?.params).toEqual({ sessionId: "s9" });
    expect(rig.frames("wizard.start").length).toBe(0);
  });

  it("cancel sends wizard.cancel and clears the stored session", async () => {
    const flow = scriptedFlow([NOTE_STEP]);
    rig = await SystemRig.start(flow.responders);
    render(<SetupWizard open onClose={() => {}} />);
    await rig.settle();
    fireEvent.click(screen.getByTestId("wizard-begin"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-note-ok")).toBeDefined();
    });
    expect(window.localStorage.getItem("kaijibot.control.wizard-session.v1")).toContain(
      "sessionId",
    );
    fireEvent.click(screen.getByTestId("wizard-cancel"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-begin")).toBeDefined();
    });
    expect(rig.frames("wizard.cancel").at(-1)?.params).toEqual({ sessionId: "s1" });
    expect(window.localStorage.getItem("kaijibot.control.wizard-session.v1")).toBeNull();
  });

  it("text steps prefill, mask sensitive input and refuse empty submits", async () => {
    const textStep = {
      id: "t1",
      type: "text" as const,
      message: "API key",
      placeholder: "sk-…",
      sensitive: true,
    };
    rig = await SystemRig.start(scriptedFlow([textStep]).responders);
    render(<SetupWizard open onClose={() => {}} />);
    await rig.settle();
    fireEvent.click(screen.getByTestId("wizard-begin"));
    await waitAnswered(() => {
      const input = screen.getByTestId("wizard-text-input") as HTMLInputElement;
      expect(input.type).toBe("password");
    });
    expect((screen.getByTestId("wizard-text-ok") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("wizard-text-input"), { target: { value: "sk-test" } });
    fireEvent.click(screen.getByTestId("wizard-text-ok"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-done")).toBeDefined();
    });
    expect(rig.frames("wizard.next").at(-1)?.params?.answer).toEqual({
      stepId: "t1",
      value: "sk-test",
    });
  });

  it("a step that says 「blank to generate」 takes the empty answer, and is masked by its words", async () => {
    // The gateway's own token prompt, word for word: an empty answer means 「make one up», and
    // its prompter never sets `sensitive`. The submit used to wait for words — that path could
    // not be reached from the wizard — and the box showed what was typed (review 2026-12-23).
    const tokenStep = {
      id: "t2",
      type: "text" as const,
      message: "Gateway token (blank to generate)",
      placeholder: "Needed for multi-machine or non-loopback access",
    };
    rig = await SystemRig.start(scriptedFlow([tokenStep]).responders);
    render(<SetupWizard open onClose={() => {}} />);
    await rig.settle();
    fireEvent.click(screen.getByTestId("wizard-begin"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-text-input")).toBeDefined();
    });
    expect((screen.getByTestId("wizard-text-input") as HTMLInputElement).type).toBe("password");
    expect((screen.getByTestId("wizard-text-ok") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("wizard-text-ok"));
    await waitAnswered(() => {
      expect(screen.getByTestId("wizard-done")).toBeDefined();
    });
    expect(rig.frames("wizard.next").at(-1)?.params?.answer).toEqual({ stepId: "t2", value: "" });
  });
});

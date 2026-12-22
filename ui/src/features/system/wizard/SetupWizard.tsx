import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import type { WizardNextResult, WizardStep } from "../../../rpc/wizard.ts";
import { wizardCancel, wizardNext, wizardStart, wizardStatus } from "../../../rpc/wizard.ts";

// T5.8 setup wizard, one step per page (card: 手机上全屏). The gateway's onboard runner
// (src/wizard/setup.ts) drives every prompt through wizard.next; this component renders the
// step that is parked and answers it. 后退 replays: the session is cancelled, a fresh one is
// started, and every answer except the last is fed to the re-run prompts by position (a new
// run issues new step ids, so the journal stores values only). 中断 just closes the overlay —
// the session keeps running server-side and the next open resumes it via wizard.status.
// Local state persists in localStorage: {sessionId, journal}.

type JournalEntry = { stepId: string; value: unknown; type?: WizardStep["type"] };

type Stored = { sessionId: string; journal: JournalEntry[] };

type Phase =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "step"; step: WizardStep }
  | { kind: "done" }
  | { kind: "failed"; message: string };

const STORE_KEY = "kaijibot.control.wizard-session.v1";

/**
 * Text answers the step marks sensitive — or that look like a key/token (the gateway's
 * `WizardSessionPrompter.text()` never sets `sensitive`, so the UI has to tell — review
 * finding) — never reach localStorage: the journal carries this sentinel instead, and the
 * 后退 replay stops in front of it, because the value no longer exists to feed.
 */
const WITHHELD = "__kaijibot-wizard-withheld__";

const SENSITIVE_TEXT_RE = /(api[ _-]?key|密钥|token|secret|password|密码)/i;

function looksSensitive(step: WizardStep): boolean {
  if (step.sensitive) {
    return true;
  }
  if (step.type !== "text") {
    return false;
  }
  return SENSITIVE_TEXT_RE.test(
    `${step.title ?? ""} ${step.message ?? ""} ${step.placeholder ?? ""}`,
  );
}

/** A text step whose words say an empty answer means something — the gateway's token prompt
 *  reads 「blank to generate」, and it makes one up. Its submit takes the empty box; every other
 *  step waits for words. */
const BLANK_ANSWER_RE = /\bblank\b|留空/i;

function blankAllowed(step: WizardStep): boolean {
  return (
    step.type === "text" &&
    BLANK_ANSWER_RE.test(`${step.title ?? ""} ${step.message ?? ""} ${step.placeholder ?? ""}`)
  );
}

function sanitizeJournal(value: unknown): JournalEntry[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter(
      (entry): entry is JournalEntry =>
        !!entry &&
        typeof entry === "object" &&
        typeof (entry as JournalEntry).stepId === "string" &&
        "value" in entry,
    )
    .map((entry) => ({
      stepId: entry.stepId,
      value: entry.value,
      ...(typeof entry.type === "string" ? { type: entry.type as JournalEntry["type"] } : {}),
    }));
}

function readStored(): Stored | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as { sessionId?: unknown; journal?: unknown };
    if (typeof parsed.sessionId !== "string" || !parsed.sessionId) {
      return null;
    }
    return { sessionId: parsed.sessionId, journal: sanitizeJournal(parsed.journal) };
  } catch {
    return null;
  }
}

function writeStored(value: Stored | null): void {
  try {
    if (value === null) {
      window.localStorage.removeItem(STORE_KEY);
    } else {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(value));
    }
  } catch {
    // Storage can be unavailable (private mode); resume then just does not survive reloads.
  }
}

function seedMultiPicked(step: WizardStep): number[] {
  const initial = Array.isArray(step.initialValue) ? step.initialValue : [];
  const values = step.options ?? [];
  const picked: number[] = [];
  for (const value of initial) {
    const index = values.findIndex(
      (option) => JSON.stringify(option.value) === JSON.stringify(value),
    );
    if (index >= 0) {
      picked.push(index);
    }
  }
  return picked;
}

export function SetupWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const request = connection.request;
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const sessionIdRef = useRef<string | null>(null);
  const runRef = useRef(0);
  const [multiPicked, setMultiPicked] = useState<number[]>([]);
  const [textValue, setTextValue] = useState("");

  const fail = (run: number, error: unknown) => {
    if (runRef.current === run) {
      setPhase({ kind: "failed", message: String(error).replace(/^Error:\s*/, "") });
    }
  };

  const applyResult = (
    result: WizardNextResult,
    sessionId: string,
    nextJournal: JournalEntry[],
    run: number,
  ) => {
    if (runRef.current !== run) {
      return;
    }
    if (result.done || !result.step) {
      sessionIdRef.current = null;
      writeStored(null);
      setJournal([]);
      if (result.status === "done") {
        setPhase({ kind: "done" });
      } else {
        setPhase({
          kind: "failed",
          message: result.error ?? result.status ?? t("wizard.unknownError"),
        });
      }
      return;
    }
    const step = result.step;
    writeStored({ sessionId, journal: nextJournal });
    setJournal(nextJournal);
    setMultiPicked(seedMultiPicked(step));
    setTextValue(typeof step.initialValue === "string" ? step.initialValue : "");
    setPhase({ kind: "step", step });
  };

  const startFresh = async (run: number): Promise<void> => {
    setPhase({ kind: "busy" });
    const started = await wizardStart(request, { mode: "local" });
    if (runRef.current !== run) {
      return;
    }
    if (!started.sessionId) {
      setPhase({ kind: "failed", message: started.error ?? t("wizard.unknownError") });
      return;
    }
    sessionIdRef.current = started.sessionId;
    applyResult(started, started.sessionId, [], run);
  };

  const startRequested = async (): Promise<void> => {
    const run = ++runRef.current;
    try {
      await startFresh(run);
    } catch (error) {
      fail(run, error);
    }
  };

  // (Re)open: resume a stored session, else show the start screen.
  useEffect(() => {
    if (!open) {
      return;
    }
    const run = ++runRef.current;
    void (async () => {
      const stored = readStored();
      if (stored) {
        setJournal(stored.journal);
        setPhase({ kind: "busy" });
        try {
          const status = await wizardStatus(request, { sessionId: stored.sessionId });
          if (runRef.current !== run) {
            return;
          }
          if (status.status === "running") {
            sessionIdRef.current = stored.sessionId;
            const current = await wizardNext(request, { sessionId: stored.sessionId });
            applyResult(current, stored.sessionId, stored.journal, run);
            return;
          }
          // The stored session is over (done/cancelled/error): the journal must not survive
          // it — the next open used to re-read the same dead session forever (review finding).
          writeStored(null);
        } catch (error) {
          // A status lookup that fails has no session behind it either; drop the storage so
          // the retry starts fresh instead of re-reading the same dead id.
          writeStored(null);
          fail(run, error);
          return;
        }
      }
      setJournal([]);
      setPhase({ kind: "idle" });
    })();
  }, [open, request]);

  const answer = async (value: unknown): Promise<void> => {
    const step = phase.kind === "step" ? phase.step : null;
    const sessionId = sessionIdRef.current;
    if (!step || !sessionId) {
      return;
    }
    const run = runRef.current;
    // Secrets stay out of localStorage: the journal keeps the sentinel (see WITHHELD).
    const nextJournal = [
      ...journal,
      {
        stepId: step.id,
        type: step.type,
        ...(step.type === "text" && looksSensitive(step)
          ? { value: WITHHELD as unknown }
          : { value }),
      },
    ];
    setPhase({ kind: "busy" });
    try {
      const result = await wizardNext(request, {
        sessionId,
        answer: { stepId: step.id, value },
      });
      applyResult(result, sessionId, nextJournal, run);
    } catch (error) {
      fail(run, error);
    }
  };

  const back = async (): Promise<void> => {
    if (journal.length === 0) {
      return;
    }
    const run = ++runRef.current;
    const replay = journal.slice(0, -1);
    setPhase({ kind: "busy" });
    try {
      const previous = sessionIdRef.current;
      if (previous) {
        await wizardCancel(request, { sessionId: previous }).catch(() => {});
      }
      const started = await wizardStart(request, { mode: "local" });
      if (runRef.current !== run) {
        return;
      }
      if (!started.sessionId) {
        setPhase({ kind: "failed", message: started.error ?? t("wizard.unknownError") });
        return;
      }
      sessionIdRef.current = started.sessionId;
      let current = started.done ? undefined : started.step;
      // Replay feeds answers by position, so it must stop at the first entry that cannot go
      // back in: a withheld secret no longer exists, and an entry whose step type differs
      // from the re-run's prompt would mis-answer it. The wizard then sits on that step.
      let fed = 0;
      for (const entry of replay) {
        if (!current) {
          break;
        }
        if (entry.value === WITHHELD || (entry.type !== undefined && entry.type !== current.type)) {
          break;
        }
        await wizardNext(request, {
          sessionId: started.sessionId,
          answer: { stepId: current.id, value: entry.value },
        });
        const following = await wizardNext(request, { sessionId: started.sessionId });
        if (runRef.current !== run) {
          return;
        }
        fed += 1;
        current = following.done ? undefined : following.step;
      }
      if (!current) {
        setPhase({ kind: "failed", message: t("wizard.unknownError") });
        return;
      }
      applyResult({ done: false, step: current }, started.sessionId, replay.slice(0, fed), run);
    } catch (error) {
      fail(run, error);
    }
  };

  const cancelWizard = async (): Promise<void> => {
    ++runRef.current;
    const sessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    writeStored(null);
    setJournal([]);
    setPhase({ kind: "idle" });
    if (sessionId) {
      await wizardCancel(request, { sessionId }).catch(() => {});
    }
  };

  if (!open) {
    return null;
  }

  const step = phase.kind === "step" ? phase.step : null;

  return (
    <div className="wizard-overlay" data-testid="wizard-overlay" role="dialog" aria-modal="true">
      <div className="wizard-panel">
        <header className="wizard-panel__header">
          <p className="wizard-panel__title">{t("wizard.title")}</p>
          <button
            type="button"
            className="wizard-panel__close"
            data-testid="wizard-close"
            aria-label={t("wizard.close")}
            onClick={onClose}
          >
            <X size={18} aria-hidden />
          </button>
        </header>

        {phase.kind === "idle" ? (
          <div className="wizard-start" data-testid="wizard-start">
            <p className="wizard-start__body">{t("wizard.startBody")}</p>
            <Button
              variant="primary"
              data-testid="wizard-begin"
              onClick={() => void startRequested()}
            >
              {t("wizard.begin")}
            </Button>
          </div>
        ) : null}

        {phase.kind === "busy" ? (
          <p className="wizard-busy" data-testid="wizard-busy">
            {t("wizard.busy")}
          </p>
        ) : null}

        {step ? (
          <div className="wizard-step" data-testid="wizard-step" data-step-type={step.type}>
            {step.title ? <p className="wizard-step__title">{step.title}</p> : null}
            {step.message ? <p className="wizard-step__message">{step.message}</p> : null}
            {step.type === "select" ? (
              <div className="wizard-options">
                {(step.options ?? []).map((option, index) => (
                  <button
                    key={index}
                    type="button"
                    className="wizard-option"
                    data-testid={`wizard-option-${index}`}
                    onClick={() => void answer(option.value)}
                  >
                    <span className="wizard-option__label">{option.label}</span>
                    {option.hint ? (
                      <span className="wizard-option__hint">{option.hint}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
            {step.type === "multiselect" ? (
              <div className="wizard-multiselect">
                <div className="wizard-chips">
                  {(step.options ?? []).map((option, index) => (
                    <button
                      key={index}
                      type="button"
                      className={`wizard-chip${multiPicked.includes(index) ? " is-on" : ""}`}
                      data-testid={`wizard-chip-${index}`}
                      aria-pressed={multiPicked.includes(index)}
                      onClick={() => {
                        setMultiPicked((prev) =>
                          prev.includes(index)
                            ? prev.filter((entry) => entry !== index)
                            : [...prev, index],
                        );
                      }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="wizard-multi-ok"
                  onClick={() => {
                    const picked = (step.options ?? []).filter((_, index) =>
                      multiPicked.includes(index),
                    );
                    void answer(picked.map((option) => option.value));
                  }}
                >
                  {t("wizard.multiOk")}
                </Button>
              </div>
            ) : null}
            {step.type === "text" ? (
              <div className="wizard-text">
                {/* The gateway's text prompts never say a value is sensitive; `looksSensitive`
                    names the ones that are, so the box masks them too. And a step whose words
                    say an empty answer means something — 「blank to generate」 — takes the empty
                    submit; it used to wait for words, and that path could not be reached from
                    here (review 2026-12-23). */}
                <input
                  className="wizard-text__input"
                  type={looksSensitive(step) ? "password" : "text"}
                  value={textValue}
                  placeholder={step.placeholder ?? ""}
                  data-testid="wizard-text-input"
                  onChange={(event) => setTextValue(event.target.value)}
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!textValue.trim() && !blankAllowed(step)}
                  data-testid="wizard-text-ok"
                  onClick={() => void answer(textValue)}
                >
                  {t("wizard.submit")}
                </Button>
              </div>
            ) : null}
            {step.type === "confirm" ? (
              <div className="wizard-confirm">
                <Button
                  variant="primary"
                  data-testid="wizard-confirm-yes"
                  onClick={() => void answer(true)}
                >
                  {t("wizard.confirmYes")}
                </Button>
                <Button data-testid="wizard-confirm-no" onClick={() => void answer(false)}>
                  {t("wizard.confirmNo")}
                </Button>
              </div>
            ) : null}
            {step.type === "note" || step.type === "progress" || step.type === "action" ? (
              <div className="wizard-note">
                <Button
                  variant="primary"
                  data-testid="wizard-note-ok"
                  onClick={() => void answer(true)}
                >
                  {t("wizard.continue")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {phase.kind === "done" ? (
          <div className="wizard-done" data-testid="wizard-done">
            <p className="wizard-done__title">{t("wizard.doneTitle")}</p>
            <p className="wizard-done__body">{t("wizard.doneBody")}</p>
            <Button variant="primary" data-testid="wizard-done-close" onClick={onClose}>
              {t("wizard.close")}
            </Button>
          </div>
        ) : null}

        {phase.kind === "failed" ? (
          <div className="wizard-failed" data-testid="wizard-failed">
            <p className="wizard-failed__title">{t("wizard.failedTitle")}</p>
            <pre className="wizard-failed__error">{phase.message}</pre>
            <Button
              variant="primary"
              data-testid="wizard-retry"
              onClick={() => void startRequested()}
            >
              {t("wizard.retry")}
            </Button>
          </div>
        ) : null}

        <footer className="wizard-panel__footer">
          <Button
            size="sm"
            data-testid="wizard-back"
            disabled={phase.kind !== "step" || journal.length === 0}
            onClick={() => void back()}
          >
            {t("wizard.back")}
          </Button>
          {phase.kind !== "idle" && phase.kind !== "done" ? (
            <Button
              size="sm"
              variant="danger"
              data-testid="wizard-cancel"
              onClick={() => void cancelWizard()}
            >
              {t("wizard.cancel")}
            </Button>
          ) : null}
        </footer>
      </div>
    </div>
  );
}

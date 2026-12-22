import { useEffect, useState } from "react";
import { formatDuration } from "../../../domain/bot-status.ts";
import { stepLineText, stepTextForStep } from "../../../domain/step-text.ts";
import type { RunView } from "../../../domain/types.ts";
import { useI18n } from "../../../i18n/index.ts";

// §5.11's current-step bar: while the bot runs it sits under the page header with a spinner,
// the live step line, the elapsed time and a two-tap stop. The waiting state (等你批准 / 等你回答)
// keeps the same two-tap stop — a waiting run is still a live run and must be stoppable.

export function CurrentStepBar({
  run,
  mode,
  waitingKind,
  onStop,
}: {
  run: RunView;
  mode: "working" | "waiting";
  /** What the bot waits for (§8.8): a question says 等你回答, everything else 等你批准. */
  waitingKind?: string;
  onStop?: () => void;
}) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (mode !== "working") {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [mode]);

  const stopControls = armed ? (
    <span className="current-step-bar__confirm">
      <span>{t("run.stopAsk")}</span>
      <button
        type="button"
        className="btn btn--danger"
        data-testid="bar-stop-confirm"
        onClick={onStop}
      >
        {t("action.stop")}
      </button>
      <button
        type="button"
        className="btn"
        data-testid="bar-stop-cancel"
        onClick={() => setArmed(false)}
      >
        {t("action.cancel")}
      </button>
    </span>
  ) : (
    <button type="button" className="btn" data-testid="bar-stop" onClick={() => setArmed(true)}>
      {t("action.stop")}
    </button>
  );

  if (mode === "waiting") {
    return (
      <div
        className="current-step-bar is-waiting"
        data-testid="current-step-bar"
        data-mode="waiting"
      >
        <span className="current-step-bar__line">
          {waitingKind === "question" ? t("run.waitingAnswer") : t("run.waitingApproval")}
        </span>
        {stopControls}
      </div>
    );
  }

  const runningStep = run.steps.find((step) => step.status === "running");
  const line = runningStep ? stepLineText(stepTextForStep(runningStep), t) : t("step.generic");
  const elapsed = formatDuration(Math.max(0, now - (run.startedAt ?? now)), t);

  return (
    <div className="current-step-bar" data-testid="current-step-bar" data-mode="working">
      <span className="current-step-bar__spinner" aria-hidden />
      <span className="current-step-bar__line">{line}</span>
      <span className="current-step-bar__elapsed">{elapsed}</span>
      {stopControls}
    </div>
  );
}

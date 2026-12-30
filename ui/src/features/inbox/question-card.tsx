import { useEffect, useRef, useState } from "react";
import { useGatewayConnection } from "../../app/useGatewayConnection.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/attention.ts";
import { answerQuestion } from "../../rpc/questions.ts";
import { describeActionError } from "./action-error.ts";

// The question card of `ask_user` (spec §8.8): the question text, one button per option, and a
// free-input row for everything the options don't cover. Answering calls `question.answer`
// with the item's id; the resolved `attention.changed` moves the card out of the open group.
// The question opens with why the bot stopped — 「它要你选：…」 (N2) — and is on the card once:
// the attention card leaves its own detail line out for an open question. Lost to the gateway,
// its buttons go gray until it is back (N4).

export function QuestionCard({
  item,
  request,
  onAnswered,
}: {
  item: AttentionItem;
  /** Overrides the connected singleton (tests). */
  request?: GatewayRequest;
  /** Called once the gateway took an answer (N3: the phone's drawer closes on it). */
  onAnswered?: () => void;
}) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const offline = connection.status !== "connected" && request === undefined;
  const question =
    typeof item.detail.question === "string" && item.detail.question
      ? item.detail.question
      : t("card.title.question");
  const options = Array.isArray(item.detail.options)
    ? item.detail.options.filter((option): option is string => typeof option === "string")
    : [];
  const [freeText, setFreeText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The success-path gate timer must not fire into an unmounted card (react testing-library
  // flagged it — "not wrapped in act", and a state write after unmount).
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const send = (answer: string) => {
    if (busy) {
      return;
    }
    setError(null);
    setBusy(true);
    const effectiveRequest: GatewayRequest =
      request ?? ((method, params) => connection.request(method, params));
    answerQuestion(effectiveRequest, item.id, answer)
      .then(() => onAnswered?.())
      .catch((err: unknown) => {
        // Said in the reader's words first (N4), the raw reason after.
        setError(describeActionError(err, t));
        setBusy(false);
      })
      .finally(() => {
        // On success the resolved attention.changed moves the card; keep the gate until then.
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setBusy(false);
        }, 800);
      });
  };

  return (
    <div className="question-card" data-testid="question-card">
      <p className="question-card__question" data-testid="question-why">
        {t("card.whyQuestion", { question })}
      </p>
      {options.length > 0 ? (
        <div className="question-card__options" data-testid="question-options">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              className="btn"
              disabled={busy || offline}
              data-testid={`question-option-${option}`}
              onClick={() => send(option)}
            >
              {option}
            </button>
          ))}
        </div>
      ) : null}
      <div className="question-card__free">
        <input
          type="text"
          className="question-card__input"
          data-testid="question-input"
          value={freeText}
          placeholder={t("question.freeInput")}
          disabled={busy || offline}
          onChange={(event) => setFreeText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && freeText.trim()) {
              send(freeText.trim());
            }
          }}
        />
        <button
          type="button"
          className="btn btn--primary"
          data-testid="question-send"
          disabled={busy || offline || !freeText.trim()}
          onClick={() => freeText.trim() && send(freeText.trim())}
        >
          {t("action.send")}
        </button>
      </div>
      {error ? (
        <p className="question-card__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

import { handoffBodyText, handoffFromName, isHandoffBriefText } from "../../domain/handoff.ts";
import type { HandoffRecord } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";

// The two handoff cards (spec §7.4): the initiating side shows 已转给 <B> · <状态> from the
// handoff records (click-through to the receiver; the note says what was handed over), and the
// receiving side renders a 【转交】/[Handoff] message as a 来自 <A> 的转交 card.

export function isHandoffTimelineMessage(text: string): boolean {
  return isHandoffBriefText(text);
}

export function SenderHandoffCard({
  record,
  toName,
  onOpen,
}: {
  record: HandoffRecord;
  /** The receiver's display name when the bot list knows it; the raw id otherwise. */
  toName?: string;
  onOpen: (record: HandoffRecord) => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="handoff-card handoff-card--sender"
      data-testid="handoff-card-sender"
      data-status={record.status}
      title={record.message}
      onClick={() => onOpen(record)}
    >
      <span>{t("handoff.senderCard", { name: toName ?? record.toAgentId })}</span>
      {record.message ? <span className="handoff-card__note">{record.message}</span> : null}
      <span className="handoff-card__status">{t(`handoff.status.${record.status}`)}</span>
    </button>
  );
}

export function ReceiverHandoffCard({ text }: { text: string }) {
  const { t } = useI18n();
  const fromName = handoffFromName(text);
  const body = handoffBodyText(text);
  return (
    <div className="handoff-card handoff-card--receiver" data-testid="handoff-card-receiver">
      <p className="handoff-card__from">
        {t("handoff.fromCard", { name: fromName ?? t("handoff.otherBot") })}
      </p>
      <div className="bubble bubble--assistant">
        <div className="bubble__markdown">{body}</div>
      </div>
    </div>
  );
}

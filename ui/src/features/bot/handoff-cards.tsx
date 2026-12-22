import { handoffBodyText, handoffFromName, isHandoffBriefText } from "../../domain/handoff.ts";
import { toSanitizedMarkdownHtml } from "../../gateway/markdown.ts";
import { useI18n } from "../../i18n/index.ts";

// The receiver's card for a 【转交】/[Handoff] message: 来自 <A> 的转交 over the brief's body.
// Handoffs were retired from the UI on 2026-12-22 (bots work together through rooms only), so
// the briefs already in transcripts are all this card will ever show — nothing here sends one.

export function isHandoffTimelineMessage(text: string): boolean {
  return isHandoffBriefText(text);
}

export function ReceiverHandoffCard({ text }: { text: string }) {
  const { t } = useI18n();
  const fromName = handoffFromName(text);
  // The brief is markdown, as every bubble's text is: rendered raw its marks showed.
  const body = toSanitizedMarkdownHtml(handoffBodyText(text));
  return (
    <div className="handoff-card handoff-card--receiver" data-testid="handoff-card-receiver">
      <p className="handoff-card__from">
        {t("handoff.fromCard", { name: fromName ?? t("handoff.otherBot") })}
      </p>
      <div className="bubble bubble--assistant">
        <div className="bubble__markdown" dangerouslySetInnerHTML={{ __html: body }} />
      </div>
    </div>
  );
}

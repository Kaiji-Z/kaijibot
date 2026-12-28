import { RotateCcw } from "lucide-react";
import { useI18n } from "../../../i18n/index.ts";
import { replyActions } from "./reply-actions.ts";

/**
 * 重新生成 (chat-parity C1, 2026-12-28): ask the same turn again. The words of its user go out
 * by the road a failed turn's 重试 takes, and the reply that was stays on the page. The timeline
 * puts it on the last reply only.
 */
export function RegenerateButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  if (!replyActions.regenerate) {
    return null;
  }
  const words = t("timeline.regenerate");
  return (
    <button
      type="button"
      className="bubble__regenerate touch-hit"
      aria-label={words}
      title={words}
      data-testid="regenerate-button"
      onClick={onClick}
    >
      <RotateCcw aria-hidden="true" />
    </button>
  );
}

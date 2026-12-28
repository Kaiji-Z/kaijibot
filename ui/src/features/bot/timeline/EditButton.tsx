import { Pencil } from "lucide-react";
import { useI18n } from "../../../i18n/index.ts";
import { replyActions } from "./reply-actions.ts";

/**
 * 编辑 (chat-parity C2, 2026-12-28): take this message's words back into the box to change
 * them. What leaves the box afterwards is a new turn; the message stays where it is. The
 * timeline puts it on the last message the user sent only.
 */
export function EditButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  if (!replyActions.edit) {
    return null;
  }
  const words = t("timeline.edit");
  return (
    <button
      type="button"
      className="bubble__edit touch-hit"
      aria-label={words}
      title={words}
      data-testid="edit-button"
      onClick={onClick}
    >
      <Pencil aria-hidden="true" />
    </button>
  );
}

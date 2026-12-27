import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { copyText } from "../../../components/clipboard.ts";
import { useI18n } from "../../../i18n/index.ts";
import { replyActions } from "./reply-actions.ts";

/** How long 「已复制」 stays on the button. */
const COPIED_MS = 1600;

/**
 * 复制 (2026-12-27): the reply's own words to the clipboard — the markdown as the model wrote
 * it, not the typeset page. A reply had no copy of its own; only each code block did.
 */
export function CopyButton({ text, testId = "copy-button" }: { text: string; testId?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  if (!replyActions.copy) {
    return null;
  }
  const words = copied ? t("timeline.copied") : t("timeline.copyReply");
  return (
    <button
      type="button"
      className={`bubble__copy touch-hit${copied ? " is-copied" : ""}`}
      aria-label={words}
      data-testid={testId}
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void copyText(text).then((written) => {
          if (written) {
            setCopied(true);
          }
        });
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {/* Said on the button for a moment: a phone has no hover, and the icon alone is too small
          to notice. One line, whatever the width. */}
      {copied ? <span className="bubble__copied">{words}</span> : null}
    </button>
  );
}

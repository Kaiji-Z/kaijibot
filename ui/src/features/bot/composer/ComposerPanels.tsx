import { FileText, X } from "lucide-react";
import type { RefObject } from "react";
import { THINK_LEVELS, type ChatCommand } from "../../../domain/chat-commands.ts";
import { useI18n } from "../../../i18n/index.ts";
import { sizeLabel, type Attachment } from "./attachments.ts";
import type { ComposerMode } from "./types.ts";

// The composer's presentational parts, out of Composer.tsx (2026-12-28) so the stateful
// component stays readable: the slash command panel, the send-mode chips, the picked images
// strip, the `/reset` confirm and the thinking-level chips. Each part is plain JSX over its
// props; the composer owns the state and makes the requests.

export function SlashPanel({
  matches,
  onPick,
}: {
  matches: ChatCommand[];
  onPick: (command: ChatCommand) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="composer__panel" role="listbox" aria-label={t("composer.panelLabel")}>
      {matches.map((command) => (
        <button
          key={command.name}
          type="button"
          role="option"
          aria-selected={false}
          className="composer__command"
          onClick={() => onPick(command)}
        >
          <span className="composer__command-name">/{command.name}</span>
          <span className="composer__command-desc">{t(command.descKey)}</span>
        </button>
      ))}
      {matches.length === 0 ? (
        <div className="composer__command">{t("composer.noMatch")}</div>
      ) : null}
    </div>
  );
}

/** The two send modes while a run is on: 补一句 (steer, the default) or 排队 (queue). */
export function ModeChips({
  mode,
  onMode,
}: {
  mode: ComposerMode;
  onMode: (mode: ComposerMode) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="composer__modes" role="group" aria-label={t("composer.modeLabel")}>
      {(["steer", "queue"] as const).map((key) => (
        <button
          key={key}
          type="button"
          className={`filter-chip${mode === key ? " is-active" : ""}`}
          aria-pressed={mode === key}
          onClick={() => onMode(key)}
        >
          {t(`action.${key}`)}
        </button>
      ))}
    </div>
  );
}

/**
 * The picked images and documents above the text box; each one can go before the message is
 * sent. An image is its own preview; a document is a block — a file icon, its name, its size —
 * never a picture (a PDF or a spreadsheet has none to show).
 */
export function AttachmentStrip({
  attachments,
  onRemove,
}: {
  attachments: Attachment[];
  onRemove: (id: string) => void;
}) {
  const { t } = useI18n();
  const removeKey = (attachment: Attachment) => (
    <button
      type="button"
      aria-label={t("composer.removeAttachment", { name: attachment.name })}
      onClick={() => onRemove(attachment.id)}
    >
      <X aria-hidden="true" />
    </button>
  );
  return (
    <div className="composer__attachments" data-testid="composer-attachments">
      {attachments.map((attachment) =>
        attachment.kind === "document" ? (
          <span
            key={attachment.id}
            className="composer__attachment composer__attachment--document"
            data-testid="composer-attachment-document"
          >
            <FileText aria-hidden="true" />
            <span className="composer__attachment-text">
              <span className="composer__attachment-name">{attachment.name}</span>
              <span className="composer__attachment-size">{sizeLabel(attachment.size ?? 0)}</span>
            </span>
            {removeKey(attachment)}
          </span>
        ) : (
          <span key={attachment.id} className="composer__attachment">
            <img src={attachment.dataUrl} alt={attachment.name} />
            {removeKey(attachment)}
          </span>
        ),
      )}
    </div>
  );
}

/** `/reset` was sent once: clearing the context asks here, with 取消 as the safe first choice. */
export function ResetConfirm({
  busy,
  cancelRef,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  cancelRef: RefObject<HTMLButtonElement | null>;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      className="composer__confirm"
      role="group"
      aria-label={t("composer.resetAsk")}
      data-testid="composer-reset-confirm"
    >
      <span>{t("composer.resetAsk")}</span>
      <button
        type="button"
        className="btn btn-push"
        data-variant="danger"
        disabled={busy}
        data-testid="composer-reset-yes"
        onClick={onConfirm}
      >
        {t("composer.resetYes")}
      </button>
      <button
        type="button"
        className="btn"
        ref={cancelRef}
        data-testid="composer-reset-no"
        onClick={onCancel}
      >
        {t("composer.resetCancel")}
      </button>
    </div>
  );
}

/** The thinking-level chips under the card (the two chips' popover). */
export function ThinkPanel({ think, onPick }: { think: string; onPick: (level: string) => void }) {
  const { t } = useI18n();
  return (
    <div className="composer__think" role="group" aria-label={t("composer.thinkChip")}>
      {THINK_LEVELS.map((level) => (
        <button
          key={level}
          type="button"
          className={`filter-chip${think === level ? " is-active" : ""}`}
          aria-pressed={think === level}
          onClick={() => onPick(level)}
        >
          {level}
        </button>
      ))}
    </div>
  );
}

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useHostDismiss } from "../app/host-back.ts";
import { useLayout } from "../app/useLayout.ts";
import { useI18n } from "../i18n/index.ts";
import { Button } from "./Button.tsx";
import { cn } from "./cn.ts";

// The drawer of detail content (spec 5.2): it rises from the bottom on the phone and slides in
// from the right on wider layouts. The background dims; Esc, the dimmed area and the close
// button dismiss it. Radix Dialog does the focus trap and the Esc handling.

export type SheetSide = "bottom" | "right";

export type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  /** Shown under the title; also what screen readers announce for the dialog. */
  description?: ReactNode;
  /** `auto` is the bottom on the phone layout and the right side everywhere else. */
  side?: SheetSide | "auto";
  /** Actions at the bottom of the sheet (buttons go here, not into `children`). */
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
};

const SIDE_CLASSES: Record<SheetSide, string> = {
  bottom:
    "inset-x-0 bottom-0 max-h-[85dvh] rounded-t-xl border-t data-[state=open]:animate-sheet-up",
  right: "inset-y-0 right-0 w-[min(420px,100vw)] border-l data-[state=open]:animate-sheet-in",
};

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  side = "auto",
  footer,
  className,
  children,
}: SheetProps) {
  const { t } = useI18n();
  const layout = useLayout();
  const resolved: SheetSide = side === "auto" ? (layout === "phone" ? "bottom" : "right") : side;
  // Open, the sheet is what the host's back key closes first (host-back.ts) — the same as Esc.
  useHostDismiss(open, () => onOpenChange(false));
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          className="fixed inset-0 z-40 bg-black/55 data-[state=open]:animate-sheet-fade"
          data-testid="sheet-overlay"
        />
        <Dialog.Content
          className={cn(
            "fixed z-50 flex flex-col border-border bg-card text-card-foreground shadow-xl",
            "focus:outline-none",
            SIDE_CLASSES[resolved],
            className,
          )}
          data-side={resolved}
          data-testid="sheet"
          // Radix links the dialog to its Description; without one the link is removed on purpose
          // (an unset `aria-describedby` would make it point at nothing).
          {...(description ? {} : { "aria-describedby": undefined })}
        >
          {resolved === "bottom" ? <div aria-hidden className="sheet-grabber" /> : null}
          <div className="flex min-h-0 items-start gap-2 border-b border-border px-4 py-3">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-base leading-6 font-semibold break-words">
                {title}
              </Dialog.Title>
              {description ? (
                <Dialog.Description className="mt-0.5 text-sm text-muted">
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" icon size="sm" aria-label={t("action.close")}>
                <X className="h-4 w-4" />
              </Button>
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
            {children}
          </div>
          {footer ? (
            <div
              className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3 pb-[max(env(safe-area-inset-bottom),0.75rem)]"
              data-testid="sheet-footer"
            >
              {footer}
            </div>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

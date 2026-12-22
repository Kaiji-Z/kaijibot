import type { ReactNode } from "react";
import { cn } from "./cn.ts";

// A small label: a state, a filter, a fact. Color never carries the meaning alone (spec 5.3):
// pair the tone with an icon or words.

export type ChipTone = "neutral" | "accent" | "warn" | "danger" | "ok";

export type ChipProps = {
  tone?: ChipTone;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
};

const TONES: Record<ChipTone, string> = {
  neutral: "border-border bg-muted text-muted",
  accent: "border-accent/40 bg-accent-subtle text-accent",
  warn: "border-warn/40 bg-warn-subtle text-warn",
  danger: "border-danger/40 bg-danger-subtle text-danger",
  ok: "border-ok/40 bg-ok-subtle text-ok",
};

export function Chip({ tone = "neutral", icon, className, children }: ChipProps) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs leading-5",
        TONES[tone],
        className,
      )}
    >
      {icon ? <span className="shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "./cn.ts";

// The one button of the app (spec 5.3: radii and colors from the theme variables). An icon-only
// button has to name itself with `aria-label`. Only the primary action gets the push-down depth
// of the design foundation (`btn-push` in styles/design.css); the flat variants take their look
// from `button[data-variant]` there (secondary = the quiet button, ghost = a text button,
// danger = the quiet button in red), so only the filled variants name Tailwind colors here.

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Square: for a button that shows an icon and nothing else. */
  icon?: boolean;
  children?: ReactNode;
};

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-accent text-accent-foreground hover:bg-accent-hover",
  secondary: "",
  ghost: "",
  danger: "bg-danger text-danger-foreground",
};

const SIZES: Record<ButtonSize, string> = {
  md: "h-9 px-3 text-sm",
  sm: "h-7 px-2 text-xs",
};

const ICON_WIDTHS: Record<ButtonSize, string> = {
  md: "w-9 px-0",
  sm: "w-7 px-0",
};

const PUSH_VARIANTS: ReadonlySet<ButtonVariant> = new Set(["primary"]);

export function Button({
  variant = "secondary",
  size = "md",
  icon = false,
  className,
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      data-variant={variant}
      data-size={size}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        "disabled:pointer-events-none disabled:opacity-50",
        VARIANTS[variant],
        SIZES[size],
        icon && ICON_WIDTHS[size],
        PUSH_VARIANTS.has(variant) && "btn-push",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

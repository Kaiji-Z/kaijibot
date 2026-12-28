import type { SVGProps } from "react";

/**
 * The slash-command key: the "/" on a key cap — the key one presses for a command. Drawn here
 * because the icon set has a bare slash (a lone stroke that read as a stray line at the toolbar's
 * end) and squares with a slash that mean "disabled". The stroke is the set's own (2/24, round),
 * so it sits beside the paperclip and the mic as one of them (operator 2026-12-28).
 */
export function SlashCommandIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <rect x="3.5" y="3.5" width="17" height="17" rx="5" />
      <path d="M14.75 7.5 9.25 16.5" />
    </svg>
  );
}

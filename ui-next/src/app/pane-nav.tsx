import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

// The building blocks of a tab's selector column (spec §14.3): section titles, rows with a tile
// and two lines, a fold. 对话's list (ConversationNav) has rows of its own because a bot row
// carries a stop button; the other four lists are built from these.

/** A group's title, with how many rows it has. */
export function NavSectionTitle({ title, count }: { title: ReactNode; count?: number }) {
  return (
    <p className="pane-nav__section-title">
      <span>{title}</span>
      {count !== undefined ? <span className="pane-nav__count">{count}</span> : null}
    </p>
  );
}

export type NavRowProps = {
  testId: string;
  active: boolean;
  onPick: () => void;
  /** The 32 px tile at the left: an icon, an initial. */
  tile: ReactNode;
  /** The tile's color: neutral, `accent`, `warn` or `danger`. */
  tone?: "accent" | "warn" | "danger";
  name: ReactNode;
  /** The second line: what this is about, in a few words. */
  line?: ReactNode;
  /** What stands at the row's end: a wait time, a state. */
  tail?: ReactNode;
  tailTone?: "warn";
  /** Where the row leads, for middle-click and for a page that renders without the router. */
  href?: string;
};

export function NavRow({
  testId,
  active,
  onPick,
  tile,
  tone,
  name,
  line,
  tail,
  tailTone,
  href,
}: NavRowProps) {
  const className = `pane-row${active ? " is-active" : ""}`;
  const body = (
    <>
      <span className="pane-row__tile" data-tone={tone} aria-hidden>
        {tile}
      </span>
      <span className="pane-row__body">
        <span className="pane-row__name">{name}</span>
        {line ? <span className="pane-row__line">{line}</span> : null}
      </span>
      {/* A count of zero is a tail too; only an absent one is left out. */}
      {tail != null ? (
        <span className="pane-row__tail" data-tone={tailTone}>
          {tail}
        </span>
      ) : null}
    </>
  );
  if (href) {
    // The href is the fallback; the click intercepts it — a bare anchor would reload the SPA.
    return (
      <a
        className={className}
        href={href}
        aria-current={active ? "true" : undefined}
        data-testid={testId}
        onClick={(event) => {
          event.preventDefault();
          onPick();
        }}
      >
        {body}
      </a>
    );
  }
  return (
    <button
      type="button"
      className={className}
      aria-pressed={active}
      data-testid={testId}
      onClick={onPick}
    >
      {body}
    </button>
  );
}

/** A list under a fold: 「已处理（N）」, a kind with its rows. */
export function NavFold({
  open,
  onToggle,
  label,
  testId,
}: {
  open: boolean;
  onToggle: () => void;
  label: ReactNode;
  testId: string;
}) {
  return (
    <button
      type="button"
      className="pane-nav__fold"
      aria-expanded={open}
      data-testid={testId}
      onClick={onToggle}
    >
      <ChevronRight className="pane-nav__fold-icon" aria-hidden />
      {label}
    </button>
  );
}

export function NavEmpty({ children }: { children: ReactNode }) {
  return <p className="pane-nav__empty">{children}</p>;
}

export function NavSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="conv-nav__skeleton" aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} />
      ))}
    </div>
  );
}

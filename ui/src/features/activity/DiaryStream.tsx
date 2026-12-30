import { useI18n } from "../../i18n/index.ts";
import type { ActivityEntry } from "../../state/activityBuffer.ts";
import { laneRunsOf } from "./derive.ts";

// The diary (D1, .goal/SPEC-needs-you-activity.md §3): the 动态 page's default view on every
// screen size since 2026-12-30 (operator), one card per thing that happened, read from the same
// rolling buffer as the board, the wall and the timeline. D1 puts the view in place; the cards
// are D2's and the page head around them is D3's.

export function DiaryStream({
  entries,
  now,
  botFilter,
  botNameOf,
}: {
  entries: readonly ActivityEntry[];
  now: number;
  botFilter: string;
  botNameOf: (id: string | null) => string;
}) {
  const { t } = useI18n();
  const runs = laneRunsOf(entries, now)
    .filter((run) => !run.subtask && (botFilter === "*" || run.botId === botFilter))
    .toSorted((a, b) => b.startMs - a.startMs);
  return (
    <div className="activity-diary" data-testid="activity-diary">
      {runs.length === 0 ? <p className="activity-empty">{t("activity.empty")}</p> : null}
      {runs.map((run) => (
        <article
          key={run.runId}
          className="diary-card"
          data-testid="diary-card"
          data-state={run.state}
          data-run-id={run.runId}
        >
          {botNameOf(run.botId)}
        </article>
      ))}
    </div>
  );
}

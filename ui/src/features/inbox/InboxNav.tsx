import { NavEmpty, NavFold, NavRow, NavSectionTitle, NavSkeleton } from "../../app/pane-nav.tsx";
import { appRouter, useRoute } from "../../app/router.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { titleKeyOf } from "./attention-actions.ts";
import { KIND_ICONS } from "./AttentionCard.tsx";
import {
  groupOpenAttention,
  isMustHandle,
  kindLabelKey,
  partitionOpen,
  splitAttention,
} from "./inbox-groups.ts";

// The 需要你 tab's selector (spec §14.3): what is open, the kinds that need a decision first,
// one row per item with how long it has been waiting; “已处理” under a fold. Which item is
// selected is the address's (`?item=`) — the page's cards and the details column follow it.

function firstLine(value: unknown): string {
  return typeof value === "string" ? (value.split("\n", 1)[0] ?? "").trim() : "";
}

/** The row's second line: the thing this item is about, in one line. */
export function itemLineOf(item: AttentionItem, nameOf: (id: string) => string): string {
  const { detail } = item;
  switch (item.kind) {
    case "approval.exec":
      return firstLine(detail.command);
    case "approval.plugin": {
      const id = firstLine(detail.pluginId);
      const pkg = firstLine(detail.packageName);
      return pkg && pkg !== id ? `${id} · ${pkg}` : id;
    }
    case "pairing":
      return firstLine(detail.displayName) || firstLine(detail.platform);
    case "question":
      return firstLine(detail.question);
    case "run.error":
      return firstLine(detail.errorMessage);
    case "run.done":
      return firstLine(detail.preview);
    case "handoff.done": {
      const from = typeof detail.fromAgentId === "string" ? detail.fromAgentId : "";
      const to = typeof detail.toAgentId === "string" ? detail.toAgentId : "";
      if (from || to) {
        return `${nameOf(from)} → ${nameOf(to)}`;
      }
      return firstLine(detail.handoffId);
    }
    default:
      return "";
  }
}

export function InboxNav() {
  const { t } = useI18n();
  const stores = useStores();
  const route = useRoute();
  const items = stores.attention((state) => state.items);
  const loaded = stores.attention((state) => state.loaded);
  const bots = stores.bots((state) => state.bots);
  const doneOpen = stores.inbox((state) => state.doneOpen);
  const setDoneOpen = stores.inbox((state) => state.setDoneOpen);
  const completedOpen = stores.inbox((state) => state.completedOpen);
  const setCompletedOpen = stores.inbox((state) => state.setCompletedOpen);
  const targetId = route.params.item ?? null;
  const nameOf = (id: string): string =>
    (id ? (bots.find((bot) => bot.id === id)?.name ?? id) : "") || "";

  const { open, done } = splitAttention(items);
  // N1: three parts, as on the page — the decisions by kind, the failed runs in a group of
  // their own, the completion notices under a fold that is closed until opened.
  const { decisions, errors, completions } = partitionOpen(open);
  const groups = groupOpenAttention(decisions);
  const now = Date.now();
  const rowOf = (item: AttentionItem) => {
    const Icon = KIND_ICONS[item.kind];
    const waiting = formatDuration(Math.max(0, now - item.createdAt), t);
    return (
      <NavRow
        key={item.id}
        testId={`inbox-row-${item.id}`}
        active={item.id === targetId}
        onPick={() => appRouter.navigate("inbox", item.id === targetId ? {} : { item: item.id })}
        tile={Icon ? <Icon /> : item.id.slice(0, 1).toUpperCase()}
        tone={isMustHandle(item.kind) ? "accent" : item.kind === "run.error" ? "danger" : undefined}
        name={item.agentId ? nameOf(item.agentId) : t(titleKeyOf(item))}
        line={itemLineOf(item, nameOf)}
        tail={t("inbox.waited", { duration: waiting })}
        tailTone={isMustHandle(item.kind) ? "warn" : undefined}
      />
    );
  };

  return (
    <div className="pane-nav" data-testid="inbox-nav">
      {!loaded ? (
        <NavSkeleton />
      ) : open.length === 0 ? (
        <NavEmpty>{t("inbox.navEmpty")}</NavEmpty>
      ) : (
        groups.map((group) => (
          <div className="pane-nav__section" key={group.kind} data-testid="inbox-group">
            <NavSectionTitle title={t(kindLabelKey(group.kind))} count={group.items.length} />
            {group.items.map(rowOf)}
          </div>
        ))
      )}
      {errors.length > 0 ? (
        <div className="pane-nav__section" data-testid="inbox-nav-errors">
          <NavSectionTitle title={t("inbox.groupErrors", { count: String(errors.length) })} />
          {errors.map(rowOf)}
        </div>
      ) : null}
      {completions.length > 0 ? (
        <div className="pane-nav__section" data-testid="inbox-completed">
          <NavFold
            open={completedOpen}
            onToggle={() => setCompletedOpen(!completedOpen)}
            label={t("inbox.showCompleted", { count: String(completions.length) })}
            testId="inbox-completed-toggle"
          />
          {completedOpen ? completions.map(rowOf) : null}
        </div>
      ) : null}
      {done.length > 0 ? (
        <div className="pane-nav__section" data-testid="inbox-done">
          <NavFold
            open={doneOpen}
            onToggle={() => setDoneOpen(!doneOpen)}
            label={t("inbox.showDone", { count: String(done.length) })}
            testId="inbox-done-toggle"
          />
          {doneOpen ? done.map(rowOf) : null}
        </div>
      ) : null}
    </div>
  );
}

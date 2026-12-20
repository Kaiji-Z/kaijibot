import { t } from "../../i18n/lib/translate.ts";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { textOfContent } from "../../domain/timeline.ts";
import { MUST_HANDLE_KINDS, titleKeyOf } from "../inbox/attention-actions.ts";

// The two notification channels of spec §4.5 (built in T3.3). The gateway registry decides what
// counts as “needs you”; this module decides when to disturb the user: only while the page is
// hidden, only with permission, and only when the settings allow the level. One pure decision
// layer over an injected port, so the tests drive visibility, permission, merging and click
// routing without a real Notification API.

export type ShownNotification = {
  title: string;
  body: string;
  /** The browser replaces the visible notification with the same tag instead of stacking. */
  tag: string;
  onclick: () => void;
};

export type NotificationPort = {
  /** "granted" | "denied" | "default"; anything else never notifies. */
  permission: () => string;
  show: (notification: ShownNotification) => void;
};

export type NotifierRoute = { route: "inbox" | "bot"; params: Record<string, string> };

export type NotifierSettings = { master: boolean; must: boolean; reminders: boolean };

export type NotifierDeps = {
  port: NotificationPort;
  /** `document.visibilityState === "hidden"` in the browser wiring. */
  hidden: () => boolean;
  now: () => number;
  /** The three switches of spec §5.10 (master, must-handle, reminders). */
  settings: () => NotifierSettings;
  route: (target: NotifierRoute) => void;
  /** `attention.ack` — notices only; approvals refuse it and are not given one. */
  ack: (id: string) => void;
};

/** run.error notifications of one bot merge within this window (spec §4.5). */
export const RUN_ERROR_MERGE_MS = 10 * 60 * 1000;

/** The reply preview length in the notification body. */
const REPLY_PREVIEW_CHARS = 120;

const MAX_NOTIFIED_RUNS = 200;

export type ChatFinalPayload = {
  runId?: string;
  sessionKey?: string;
  message?: { role?: string; provider?: string; content?: unknown };
};

export function createNotifier(deps: NotifierDeps) {
  /** agentId → last run.error notification time (the merge window of §4.5). */
  const runErrorAt = new Map<string, number>();
  /** Runs whose run.done / handoff.done already notified; their final reply stays silent. */
  const notifiedRuns = new Set<string>();

  function gate(level: "must" | "reminder" | "reply"): boolean {
    const settings = deps.settings();
    if (!settings.master || !deps.hidden() || deps.port.permission() !== "granted") {
      return false;
    }
    if (level === "must") {
      return settings.must;
    }
    if (level === "reminder") {
      return settings.reminders;
    }
    return true;
  }

  function show(
    title: string,
    body: string,
    tag: string,
    target: NotifierRoute,
    ackId?: string,
  ): void {
    deps.port.show({
      title,
      body,
      tag,
      onclick: () => {
        deps.route(target);
        if (ackId) {
          deps.ack(ackId);
        }
      },
    });
  }

  function markNotifiedRun(runId: string): void {
    notifiedRuns.add(runId);
    if (notifiedRuns.size > MAX_NOTIFIED_RUNS) {
      const oldest = notifiedRuns.values().next().value;
      if (oldest !== undefined) {
        notifiedRuns.delete(oldest);
      }
    }
  }

  function botLabel(item: AttentionItem): string {
    const agent = item.agentId ?? "";
    return t("page.bot", { id: agent });
  }

  return {
    /** Channel 2: a new “needs you” entry (only `added` notifies; updates never re-disturb). */
    handleAttentionItem(item: AttentionItem, reason: string): void {
      if (reason !== "added") {
        return;
      }
      if (MUST_HANDLE_KINDS.has(item.kind)) {
        if (!gate("must")) {
          return;
        }
        show(t(titleKeyOf(item)), t("notify.openInbox"), `attention:${item.id}`, {
          route: "inbox",
          params: { item: item.id },
        });
        return;
      }
      // Reminders: run.error merges per bot within the window; done items cover their run's
      // reply (§4.5: the registry announces the “done” before the raw final arrives).
      if (!gate("reminder")) {
        return;
      }
      if (item.kind === "run.error") {
        const agent = item.agentId ?? "";
        const last = runErrorAt.get(agent);
        const at = deps.now();
        if (last !== undefined && at - last < RUN_ERROR_MERGE_MS) {
          return;
        }
        runErrorAt.set(agent, at);
        show(
          t(titleKeyOf(item)),
          botLabel(item),
          `run.error:${agent}`,
          { route: "bot", params: { id: agent } },
          item.id,
        );
        return;
      }
      if (item.kind === "run.done" || item.kind === "handoff.done") {
        if (item.runId) {
          markNotifiedRun(item.runId);
        }
        const from =
          typeof item.detail.fromAgentId === "string" ? item.detail.fromAgentId : undefined;
        const agent =
          item.kind === "handoff.done" ? (from ?? (item.agentId ?? "")) : (item.agentId ?? "");
        show(
          t(titleKeyOf(item)),
          item.kind === "handoff.done"
            ? t("page.bot", { id: String(item.detail.toAgentId ?? agent) })
            : botLabel(item),
          `${item.kind}:${item.id}`,
          { route: "bot", params: { id: agent } },
          item.id,
        );
      }
    },

    /** Channel 1: the final assistant reply of a run (the Launcher's behavior, kept for web). */
    handleChatFinal(payload: ChatFinalPayload): void {
      if (payload.message?.role !== "assistant") {
        return;
      }
      // The injected failure message (spec erratum R2) is not a real reply; its run.error
      // entry already notified through channel 2.
      if (payload.message.provider === "kaijibot") {
        return;
      }
      if (payload.runId && notifiedRuns.has(payload.runId)) {
        return;
      }
      if (!gate("reply")) {
        return;
      }
      const agent = payload.sessionKey ? (botIdOfSessionKey(payload.sessionKey) ?? "") : "";
      const text = textOfContent(payload.message.content).trim().slice(0, REPLY_PREVIEW_CHARS);
      show(
        t("page.bot", { id: agent }),
        text || t("step.reply"),
        `reply:${payload.sessionKey ?? payload.runId ?? ""}`,
        { route: "bot", params: { id: agent } },
      );
    },
  };
}

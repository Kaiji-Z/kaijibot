import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import { textOfContent } from "../../domain/timeline.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { t } from "../../i18n/lib/translate.ts";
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

/** N5: run → session is kept for the last few hundred runs this connection saw start. */
const MAX_REMEMBERED_RUNS = 500;

const RUN_ERROR_ID_PREFIX = "run.error:";

/** The bot page as the `session=<key>` deep link opens it (domain/deep-link.ts): a key of the
 *  shape `agent:<id>:…` names its bot; any other key leaves the id to the page. */
export function botRouteOf(sessionKey: string | undefined, agentId: string): NotifierRoute {
  if (!sessionKey) {
    return { route: "bot", params: { id: agentId } };
  }
  const match = /^agent:([^:]+):/.exec(sessionKey);
  return { route: "bot", params: { id: match ? match[1] : agentId, session: sessionKey } };
}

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
  /** runId → the session it ran in, from the run starts the connection saw (N5). */
  const runSessions = new Map<string, string>();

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

  /** The run an item is about: the field, the detail, or the id of an error. */
  function runIdOf(item: AttentionItem): string | undefined {
    if (item.runId) {
      return item.runId;
    }
    const detailRunId = item.detail.runId;
    if (typeof detailRunId === "string" && detailRunId) {
      return detailRunId;
    }
    if (item.kind === "run.error" && item.id.startsWith(RUN_ERROR_ID_PREFIX)) {
      return item.id.slice(RUN_ERROR_ID_PREFIX.length) || undefined;
    }
    return undefined;
  }

  /** The conversation an item happened in — its own key, else the one remembered for its run. */
  function sessionOf(item: AttentionItem): string | undefined {
    if (item.sessionKey) {
      return item.sessionKey;
    }
    const runId = runIdOf(item);
    return runId ? runSessions.get(runId) : undefined;
  }

  return {
    /** N5: a run started in a session — every connection sees it (`sessions.changed`
     *  phase=start); remembered so the run's notice can open that conversation. */
    rememberRun(sessionKey: string, runId: string): void {
      if (!sessionKey || !runId || runSessions.has(runId)) {
        return;
      }
      runSessions.set(runId, sessionKey);
      if (runSessions.size > MAX_REMEMBERED_RUNS) {
        const oldest = runSessions.keys().next().value;
        if (oldest !== undefined) {
          runSessions.delete(oldest);
        }
      }
    },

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
          // N5: the conversation that failed, when its run's start was seen.
          botRouteOf(sessionOf(item), agent),
          item.id,
        );
        return;
      }
      if (item.kind === "run.done" || item.kind === "handoff.done") {
        // The wire item carries its run in the detail (the registry's shape); a top-level
        // `runId` is kept for the store's replay path. Until N5 only the top-level one was
        // read, so a long run's final reply notified a second time.
        const runId = runIdOf(item);
        if (runId) {
          markNotifiedRun(runId);
        }
        const from =
          typeof item.detail.fromAgentId === "string" ? item.detail.fromAgentId : undefined;
        const agent =
          item.kind === "handoff.done" ? (from ?? item.agentId ?? "") : (item.agentId ?? "");
        show(
          t(titleKeyOf(item)),
          item.kind === "handoff.done"
            ? t("page.bot", { id: String(item.detail.toAgentId ?? agent) })
            : botLabel(item),
          `${item.kind}:${item.id}`,
          // N5: the conversation it happened in when the run's start was seen — a handoff's
          // delegated run, a long run's own session; otherwise the bot's page as before.
          botRouteOf(sessionOf(item), agent),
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

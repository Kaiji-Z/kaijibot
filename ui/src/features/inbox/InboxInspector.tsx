import { appRouter, useRoute } from "../../app/router.ts";
import { useLayout } from "../../app/useLayout.ts";
import { formatDuration } from "../../domain/bot-status.ts";
import { botIdOfSessionKey } from "../../domain/run-steps.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { useI18n } from "../../i18n/index.ts";
import { useStores } from "../../state/stores-context.tsx";
import { titleKeyOf } from "./attention-actions.ts";
import { isMustHandle, KIND_ORDER, kindLabelKey, splitAttention } from "./inbox-groups.ts";

// The 需要你 tab's details column (spec §14.3): the selected item's context — which bot, which
// run, the whole of what it asks — and a way into that conversation. The decision itself stays
// on the card in the middle column — except on the phone, where this is the bottom drawer and
// its footer carries the decision (N3). With nothing selected: how many of each kind are open.

/** Longer text is cut here; a command or an error is read in full well before that. */
const TEXT_CAP = 4000;

type Field = {
  /** The i18n key of the field's name. */
  key: string;
  value: string;
  /** An identifier: set in the monospace face, broken anywhere when it is long. */
  mono: boolean;
};

type Detail = {
  fields: Field[];
  /** Something long, shown whole under the fields: a command, a question, an error. */
  long: { key: string; text: string } | null;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function whole(value: string): string {
  return value.length > TEXT_CAP ? `${value.slice(0, TEXT_CAP)}\n…` : value;
}

/** What the item is about, by kind — everything the card shortens, at full length. */
function detailOf(item: AttentionItem, nameOf: (id: string) => string): Detail {
  const { detail } = item;
  const fields: Field[] = [];
  const add = (key: string, value: string, mono = true) => {
    if (value) {
      fields.push({ key, value, mono });
    }
  };
  let long: Detail["long"] = null;
  const longOf = (key: string, value: unknown) => (text(value) ? { key, text: text(value) } : null);
  switch (item.kind) {
    case "approval.exec":
      long = longOf("insp.inboxCommand", detail.command);
      add("insp.inboxCwd", text(detail.cwd));
      break;
    case "approval.plugin":
      add("insp.inboxPlugin", text(detail.pluginId));
      add("insp.inboxPackage", text(detail.packageName));
      break;
    case "pairing":
      add("insp.inboxDevice", text(detail.displayName), false);
      add("insp.inboxPlatform", text(detail.platform), false);
      add("insp.inboxClient", text(detail.clientId));
      break;
    case "question":
      long = longOf("insp.inboxQuestion", detail.question);
      break;
    case "run.error":
      long = longOf("insp.inboxError", detail.errorMessage);
      break;
    case "run.done":
      long = longOf("insp.inboxPreview", detail.preview);
      break;
    case "handoff.done": {
      const from = text(detail.fromAgentId);
      const to = text(detail.toAgentId);
      if (from || to) {
        add("insp.inboxRoute", `${nameOf(from)} → ${nameOf(to)}`, false);
      }
      add("insp.inboxHandoff", text(detail.handoffId));
      break;
    }
    default:
      break;
  }
  return { fields, long };
}

/** The conversation this item is about: the bot, and its session when the item names one. */
export function conversationOf(item: AttentionItem): { botId: string; session?: string } | null {
  // A handoff's result lives with the receiving bot; the note, with the sender.
  const botId =
    item.kind === "handoff.done"
      ? text(item.detail.toAgentId) || text(item.detail.fromAgentId) || item.agentId
      : item.agentId;
  if (!botId) {
    return null;
  }
  const sessionKey = text(item.sessionKey);
  return botIdOfSessionKey(sessionKey) === botId ? { botId, session: sessionKey } : { botId };
}

const STATUS_KEY: Record<AttentionItem["status"], string> = {
  open: "insp.statusOpen",
  acknowledged: "insp.statusAcknowledged",
  resolved: "insp.statusResolved",
};

function ItemInspector({ item, nameOf }: { item: AttentionItem; nameOf: (id: string) => string }) {
  const { t } = useI18n();
  // On the phone this is the bottom drawer and its footer carries the decision (N3): the note
  // that sends the reader to the card is true only where the card stands beside, and an open
  // question is asked once — in the footer, with its options.
  const decidedInDrawer = useLayout() === "phone";
  const { fields, long: detail } = detailOf(item, nameOf);
  const long =
    decidedInDrawer && item.kind === "question" && item.status === "open" ? null : detail;
  const conversation = conversationOf(item);
  const head: Field[] = [];
  if (item.agentId) {
    head.push({ key: "insp.inboxBot", value: nameOf(item.agentId), mono: false });
  }
  head.push({
    key: "insp.inboxWaited",
    value: formatDuration(Math.max(0, Date.now() - item.createdAt), t),
    mono: false,
  });
  head.push({ key: "insp.inboxStatus", value: t(STATUS_KEY[item.status]), mono: false });
  if (text(item.runId)) {
    head.push({ key: "insp.inboxRun", value: text(item.runId), mono: true });
  }
  if (text(item.sessionKey)) {
    head.push({ key: "insp.inboxSession", value: text(item.sessionKey), mono: true });
  }
  return (
    <div className="inspector" data-testid="inspector-inbox" data-kind={item.kind}>
      <h2 className="inspector__title">{t(titleKeyOf(item))}</h2>
      <dl className="inspector__rows">
        {[...head, ...fields].map((field) => (
          <div className="inspector__row" key={field.key}>
            <dt>{t(field.key)}</dt>
            <dd className={field.mono ? "inspector__mono" : undefined}>{field.value}</dd>
          </div>
        ))}
      </dl>
      {long ? (
        <>
          <h3 className="inspector__subtitle">{t(long.key)}</h3>
          <pre className="inspector__pre" data-testid="inspector-inbox-text">
            {whole(long.text)}
          </pre>
        </>
      ) : null}
      {conversation ? (
        <button
          type="button"
          className="btn"
          data-testid="inspector-inbox-open"
          onClick={() =>
            appRouter.navigate("bot", {
              id: conversation.botId,
              ...(conversation.session ? { session: conversation.session } : {}),
            })
          }
        >
          {t("insp.openChat")}
        </button>
      ) : null}
      {item.status === "open" && isMustHandle(item.kind) && !decidedInDrawer ? (
        <p className="inspector__note">{t("insp.inboxDecide")}</p>
      ) : null}
    </div>
  );
}

export function InboxInspector() {
  const { t } = useI18n();
  const stores = useStores();
  const route = useRoute();
  const items = stores.attention((state) => state.items);
  const bots = stores.bots((state) => state.bots);
  const nameOf = (id: string): string =>
    (id ? (bots.find((bot) => bot.id === id)?.name ?? id) : "") || "";
  const targetId = route.params.item ?? null;
  const target = targetId ? (items.find((item) => item.id === targetId) ?? null) : null;

  if (!targetId) {
    const { open } = splitAttention(items);
    return (
      <div className="inspector" data-testid="inspector-inbox">
        <h2 className="inspector__title">{t("nav.inbox")}</h2>
        <ul className="inspector__list">
          {KIND_ORDER.map((kind) => {
            const count = open.filter((item) => item.kind === kind).length;
            return (
              <li key={kind}>
                <span>{t(kindLabelKey(kind))}</span>
                <span className="inspector__muted" data-testid={`inspector-inbox-count-${kind}`}>
                  {count}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="inspector__note">{t("insp.inboxPick")}</p>
      </div>
    );
  }
  if (!target) {
    return (
      <div className="inspector" data-testid="inspector-inbox">
        <p className="inspector__note">{t("insp.inboxMissing")}</p>
      </div>
    );
  }
  return <ItemInspector item={target} nameOf={nameOf} />;
}

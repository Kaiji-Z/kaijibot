// Coordination texts (spec §8.5): the briefs the gateway composes for room messages and
// handoffs. They are read by the receiving model AND recognized by the UI through the fixed
// 【转交】 / [Handoff] first-line markers, so the wording is part of the contract.

export type CoordinationLocale = "en" | "zh-CN";

const LOCALES: ReadonlySet<CoordinationLocale> = new Set<CoordinationLocale>(["en", "zh-CN"]);

export function normalizeCoordinationLocale(value: unknown): CoordinationLocale {
  return value === "en" ? "en" : "zh-CN";
}

export function isCoordinationLocale(value: unknown): value is CoordinationLocale {
  return LOCALES.has(value as CoordinationLocale);
}

/** The label put on each member's room session when the room is created. */
export function roomSessionLabel(roomName: string, locale: CoordinationLocale = "zh-CN"): string {
  return locale === "en" ? `Room: ${roomName}` : `房间：${roomName}`;
}

export type RoomBriefMember = {
  agentId: string;
  name: string;
};

export type RoomBriefInput = {
  roomName: string;
  /** All members, in room order. */
  members: RoomBriefMember[];
  /** The members this message goes to (subset of members). */
  targets: RoomBriefMember[];
  /** The other members' room sessions, so one bot can read the room's side conversations. */
  others: Array<{ name: string; sessionKey: string }>;
  message: string;
  locale?: CoordinationLocale;
};

/** The message body sent to a room member on behalf of the user (§7.5 / §8.5). */
export function formatRoomBrief(input: RoomBriefInput): string {
  const locale = input.locale ?? "zh-CN";
  const memberNames = input.members
    .map((member) => member.name)
    .join(locale === "en" ? ", " : "、");
  const targetNames = input.targets
    .map((member) => member.name)
    .join(locale === "en" ? ", " : "、");
  const others =
    input.others.length > 0
      ? input.others
          .map((entry) => `${entry.name}=${entry.sessionKey}`)
          .join(locale === "en" ? "; " : "；")
      : "";
  if (locale === "en") {
    const first = `[Room: ${input.roomName}] Members: ${memberNames}. This message was sent by the user in the room, to: ${targetNames}.`;
    const second = others
      ? `Other members' conversations in this room: ${others}`
      : "There are no other members' conversations in this room.";
    return `${first}\n${second}\n\n${input.message}`;
  }
  const first = `【房间：${input.roomName}】成员：${memberNames}。这句话由用户在房间里发出，发给：${targetNames}。`;
  const second = others
    ? `其他成员在这个房间里的对话：${others}`
    : "这个房间里没有其他成员的对话。";
  return `${first}\n${second}\n\n${input.message}`;
}

/** The brief prepended when bot A hands a conversation to bot B (§7.4 / §8.5). */
export function formatHandoffBrief(input: {
  fromName: string;
  quote?: string;
  message: string;
  coordinator?: boolean;
  locale?: CoordinationLocale;
}): string {
  const locale = input.locale ?? "zh-CN";
  const lines: string[] = [];
  if (locale === "en") {
    if (input.coordinator) {
      lines.push(
        "Please dispatch this task.",
        `[Handoff] Conversation handed over by bot "${input.fromName}" (the user handed this over to you there).`,
      );
    } else {
      lines.push(
        `[Handoff] Conversation handed over by bot "${input.fromName}" (the user handed this over to you there).`,
      );
    }
    if (input.quote) {
      lines.push(`Quoted: ${input.quote}`);
    }
    lines.push("", input.message);
    return lines.join("\n");
  }
  if (input.coordinator) {
    lines.push("请由你来分派这件事。");
  }
  lines.push(`【转交】来自 bot「${input.fromName}」的对话（用户在那里把这件事转交给你）`);
  if (input.quote) {
    lines.push(`原话：${input.quote}`);
  }
  lines.push("", input.message);
  return lines.join("\n");
}

/** The note left in A's own transcript after a handoff (§8.5). */
export function formatHandoffOriginNote(input: {
  toName: string;
  message: string;
  locale?: CoordinationLocale;
}): string {
  const locale = input.locale ?? "zh-CN";
  const preview = input.message.slice(0, 80);
  return locale === "en"
    ? `Handed over to "${input.toName}": ${preview}`
    : `已转交给「${input.toName}」：${preview}`;
}

/** The dispatch line 交给总管 puts above the marker (§7.6), in both locales. */
const HANDOFF_DISPATCH_LINES: ReadonlySet<string> = new Set([
  "请由你来分派这件事。",
  "Please dispatch this task.",
]);

/** `isHandoffBrief`: line 1 starts with 【转交】 or [Handoff], or the coordinator's dispatch
 *  line is line 1 and the marker line 2 (§8.5). */
export function isHandoffBrief(text: string): boolean {
  const lines = text.split("\n");
  const firstLine = lines[0] ?? "";
  const trimmed = firstLine.trimStart();
  if (trimmed.startsWith("【转交】") || trimmed.startsWith("[Handoff]")) {
    return true;
  }
  const second = (lines[1] ?? "").trimStart();
  return (
    HANDOFF_DISPATCH_LINES.has(firstLine.trim()) &&
    (second.startsWith("【转交】") || second.startsWith("[Handoff]"))
  );
}

/** `isHandoffOriginNote`: the assistant note in A's transcript carries label "handoff". */
export function isHandoffOriginNote(label: unknown): boolean {
  return label === "handoff";
}

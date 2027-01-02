import { HEARTBEAT_TOKEN } from "../auto-reply/tokens.js";
import {
  DEFAULT_COGNITIVE_LOCALE,
  L,
  pickLocalized,
  type CognitiveLocale,
} from "../cognitive/cognitive-locale.js";
import { normalizeLowercaseStringOrEmpty } from "../shared/string-coerce.js";

const INSIGHT_EVENT_PROMPT = L(
  "一条主动洞察已生成（内容在系统消息中）。请用自然的方式将其分享给用户。\n保持原意但可以用你自己的语言表达，让它读起来像对话而非推送通知。\n如果洞察包含来源链接，保留它们。",
  "A proactive insight has been generated (content in the system message). Share it with the user in a natural way.\nKeep the original meaning but feel free to express it in your own words so it reads like a conversation, not a push notification.\nIf the insight contains source links, keep them.",
);

// The evolution heartbeat follows a person's message unasked (a turn with three or more tool calls
// raises the signal), so a "not worth a skill" is said with the silent token and nothing reaches
// the user. Until 2027-01-02 the prompt asked for a natural-language reply in every case, and on
// a vendor's agent — whose own tool calls raise the signal on nearly every substantive answer —
// that put an "evaluated it, not worth saving" after each one. A turn that has none of these
// tools (a vendor's agent) can only ever be silent here, and the prompt tells it so.
const EVOLUTION_EVENT_PROMPT = L(
  "你收到了一个技能进化信号（内容在系统消息中）。请根据完整对话上下文自主判断这个任务模式是否值得保存为可复用技能。\n\n判断流程：\n1. 值得 → 调用 evaluate_skill_evolution 工具生成技能草稿，再根据返回的 complexityScore 和 recentSuggestions 决定怎么说：\n   - 值得且不频繁 → 告诉用户你生成了一个技能草稿，问要不要保存\n   - 值得但近期已建议过类似内容 → 告诉用户你静默创建了技能，下次需要时可以直接用\n2. 不值得（太简单、一次性需求、已有技能已覆盖）→ 不要打扰用户：只回复 HEARTBEAT_OK，不输出别的内容。\n3. 你没有这些工具可用时（例如这一轮运行在别的智能体上）→ 同样只回复 HEARTBEAT_OK。\n\n如果用户想修改已有技能，使用 patch_skill 工具。",
  "You received a skill evolution signal (content in the system message). Based on the full conversation context, decide autonomously whether this task pattern is worth saving as a reusable skill.\n\nDecision flow:\n1. Worth it → call the evaluate_skill_evolution tool to generate a skill draft, then going by the returned complexityScore and recentSuggestions:\n   - Worth it and not frequent → tell the user you generated a skill draft and ask if they want to save it\n   - Worth it but similar content was suggested recently → tell the user you silently created the skill for next time\n2. Not worth it (too simple, a one-off need, an existing skill already covers it) → do not disturb the user: reply with HEARTBEAT_OK and nothing else.\n3. When you do not have these tools (a turn that runs on another agent, for example) → reply with HEARTBEAT_OK as well.\n\nIf the user wants to modify an existing skill, use the patch_skill tool.",
);

/**
 * First line of the HEARTBEAT.md periodic-tasks prompt (heartbeat-runner.ts builds the
 * rest). Exported so the shared system-event-turn display rule pins its opener against
 * this constant instead of a copied literal.
 */
export const PERIODIC_TASKS_PROMPT_OPENER = "Run the following periodic tasks";

// Build a dynamic prompt for cron events by embedding the actual event content.
// This ensures the model sees the reminder text directly instead of relying on
// "shown in the system messages above" which may not be visible in context.
export function buildCronEventPrompt(
  pendingEvents: string[],
  opts?: {
    deliverToUser?: boolean;
  },
): string {
  const deliverToUser = opts?.deliverToUser ?? true;
  const eventText = pendingEvents.join("\n").trim();
  if (!eventText) {
    if (!deliverToUser) {
      return (
        "A scheduled cron event was triggered, but no event content was found. " +
        "Handle this internally and reply HEARTBEAT_OK when nothing needs user-facing follow-up."
      );
    }
    return (
      "A scheduled cron event was triggered, but no event content was found. " +
      "Reply HEARTBEAT_OK."
    );
  }
  if (!deliverToUser) {
    return (
      "A scheduled reminder has been triggered. The reminder content is:\n\n" +
      eventText +
      "\n\nHandle this reminder internally. Do not relay it to the user unless explicitly requested."
    );
  }
  return (
    "A scheduled reminder has been triggered. The reminder content is:\n\n" +
    eventText +
    "\n\nPlease relay this reminder to the user in a helpful and friendly way."
  );
}

export function buildExecEventPrompt(opts?: { deliverToUser?: boolean }): string {
  const deliverToUser = opts?.deliverToUser ?? true;
  if (!deliverToUser) {
    return (
      "An async command you ran earlier has completed. The result is shown in the system messages above. " +
      "Handle the result internally. Do not relay it to the user unless explicitly requested."
    );
  }
  return (
    "An async command you ran earlier has completed. The result is shown in the system messages above. " +
    "Please relay the command output to the user in a helpful way. If the command succeeded, share the relevant output. " +
    "If it failed, explain what went wrong."
  );
}

const HEARTBEAT_OK_PREFIX = normalizeLowercaseStringOrEmpty(HEARTBEAT_TOKEN);

// Detect heartbeat-specific noise so cron reminders don't trigger on non-reminder events.
function isHeartbeatAckEvent(evt: string): boolean {
  const trimmed = evt.trim();
  if (!trimmed) {
    return false;
  }
  const lower = normalizeLowercaseStringOrEmpty(trimmed);
  if (!lower.startsWith(HEARTBEAT_OK_PREFIX)) {
    return false;
  }
  const suffix = lower.slice(HEARTBEAT_OK_PREFIX.length);
  if (suffix.length === 0) {
    return true;
  }
  return !/[a-z0-9_]/.test(suffix[0]);
}

function isHeartbeatNoiseEvent(evt: string): boolean {
  const lower = normalizeLowercaseStringOrEmpty(evt);
  if (!lower) {
    return false;
  }
  return (
    isHeartbeatAckEvent(lower) ||
    lower.includes("heartbeat poll") ||
    lower.includes("heartbeat wake")
  );
}

export function isExecCompletionEvent(evt: string): boolean {
  return normalizeLowercaseStringOrEmpty(evt).includes("exec finished");
}

export function isEvolutionSignalEvent(evt: string): boolean {
  return evt.includes("[Evolution Signal]");
}

export function isInsightEvent(evt: string): boolean {
  return evt.includes("[Cognitive Insight]");
}

export function buildInsightEventPrompt(
  locale: CognitiveLocale = DEFAULT_COGNITIVE_LOCALE,
): string {
  return pickLocalized(INSIGHT_EVENT_PROMPT, locale);
}

export function buildEvolutionEventPrompt(
  opts?: { deliverToUser?: boolean },
  locale: CognitiveLocale = DEFAULT_COGNITIVE_LOCALE,
): string {
  const deliverToUser = opts?.deliverToUser ?? true;
  if (!deliverToUser) {
    return (
      "A skill evolution signal has been received (shown in system messages above). " +
      "Evaluate the signal and call evaluate_skill_evolution if the pattern is worth saving as a reusable skill. " +
      "Handle this internally."
    );
  }
  return pickLocalized(EVOLUTION_EVENT_PROMPT, locale);
}

// Returns true when a system event should be treated as real cron reminder content.
export function isCronSystemEvent(evt: string) {
  if (!evt.trim()) {
    return false;
  }
  return !isHeartbeatNoiseEvent(evt) && !isExecCompletionEvent(evt);
}

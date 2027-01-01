import type { ExecApprovalDecision } from "../../infra/exec-approvals.js";
import type {
  AcpPermissionContext,
  AcpPermissionDecision,
  AcpPermissionRequest,
} from "../client-runtime/index.js";

/**
 * Answers an agent's `session/request_permission` the way the embedded loop
 * answers a tool that needs the operator: the request goes to the existing
 * approval chain (Feishu cards, the Control UI's needs-you list, `/approve`),
 * and the operator's decision comes back as one of the agent's own options.
 * Nothing is approved on the operator's behalf — except, under an explicit
 * full-access setting, an ordinary tool call; a plan to confirm, a question
 * to answer, or an option that carries a warning is always put to the
 * operator. A timeout, no route to an approver, or a failure is a refusal.
 */

/** What the approval chain is asked, in its own terms (`plugin.approval.request`). */
export type AcpPermissionAsk = {
  pluginId?: string;
  title: string;
  description: string;
  severity: "info" | "warning" | "critical";
  toolName: string;
  toolCallId: string;
  agentId?: string;
  sessionKey?: string;
};

/** Asks the approval chain; null when nobody decided (timeout, no approver). */
export type AcpPermissionAsker = (ask: AcpPermissionAsk) => Promise<ExecApprovalDecision | null>;

export type AcpPermissionScope = {
  pluginId?: string;
  /** The conversation the agent is working for, so the approval lands where the turn came from. */
  sessionKey?: string;
  agentId?: string;
};

export type AcpPermissionHandler = (
  request: AcpPermissionRequest,
  context: AcpPermissionContext,
  scope: AcpPermissionScope,
) => Promise<AcpPermissionDecision>;

export type AcpPermissionRequestKind = "tool" | "plan-or-question";

type ToolCallLike = {
  toolCallId?: string | null;
  title?: string | null;
  kind?: string | null;
  status?: unknown;
  rawInput?: unknown;
  content?: unknown;
  locations?: Array<{ path?: string | null; line?: number | null }> | null;
};

type OptionLike = { optionId: string; name?: string; kind?: string };

/** ACP's tool kinds; anything else (or none) may be a plan or a question in a tool call's clothes. */
const TOOL_KINDS = new Set([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch",
  "other",
]);

const PLAN_OR_QUESTION_RE =
  /\bplan\b|continue|proceed|keep going|question|confirm|ask you|是否继续|计划|提问|确认/i;

/** An option whose name reads as a warning is never chosen for the operator. */
export const DANGEROUS_OPTION_RE =
  /danger|unsafe|irreversible|force|permanent|\bwipe\b|skip (all )?checks|危险|强制|不可逆|永久|跳过/i;

export function classifyPermissionRequest(toolCall: ToolCallLike): AcpPermissionRequestKind {
  const kind = toolCall.kind ?? "";
  const raw = toolCall.rawInput;
  const rawKeys = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.keys(raw) : [];
  const asksSomething =
    PLAN_OR_QUESTION_RE.test(toolCall.title ?? "") ||
    rawKeys.some((key) => /^(questions?|plan|choices|options)$/i.test(key));
  if (kind === "other" && asksSomething) {
    return "plan-or-question";
  }
  if (!TOOL_KINDS.has(kind) && (asksSomething || rawKeys.length === 0)) {
    return "plan-or-question";
  }
  return "tool";
}

const clip = (text: string, max: number): string =>
  text.trim().length > max ? `${text.trim().slice(0, max - 1)}…` : text.trim();

const TITLE_BY_KIND: Record<string, string> = {
  execute: "Run a command",
  edit: "Change a file",
  delete: "Delete files",
  move: "Move files",
  fetch: "Fetch a URL",
  read: "Read files",
  search: "Search",
  think: "Think",
  switch: "Switch tools",
};

/** The request in a few words a person can judge, within the chain's limits. */
export function describePermissionRequest(toolCall: ToolCallLike): {
  title: string;
  description: string;
  severity: AcpPermissionAsk["severity"];
} {
  // An ordinary tool call is named by what it does; anything else keeps the agent's own words.
  const kindTitle = TITLE_BY_KIND[toolCall.kind ?? ""];
  const title = kindTitle || (toolCall.title ?? "").trim() || "Use a tool";
  const raw = toolCall.rawInput;
  let description = "";
  if (typeof raw === "string") {
    description = raw;
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    // Agents spell the two fields a person judges by as they like — agy 1.6.7 writes `CommandLine`.
    const pick = (names: string[]): string | undefined => {
      for (const name of names) {
        const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === name);
        const value = key ? record[key] : undefined;
        if (typeof value === "string" && value.trim()) {
          return value;
        }
      }
      return undefined;
    };
    const command = pick(["command", "commandline", "cmd"]);
    const path = pick(["path", "file_path", "filepath"]);
    if (command) {
      description = command;
    } else if (path) {
      const located = toolCall.locations?.find((location) => location.path === path);
      description = located?.line ? `${path}:${located.line}` : path;
    }
  }
  if (!description) {
    const blocks = Array.isArray(toolCall.content)
      ? toolCall.content
      : toolCall.content
        ? [toolCall.content]
        : [];
    description = blocks
      .map((block) => {
        const typed = block as { type?: unknown; content?: { type?: unknown; text?: unknown } };
        return typed?.type === "content" &&
          typed.content?.type === "text" &&
          typeof typed.content.text === "string"
          ? typed.content.text
          : "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (!description) {
    description = (toolCall.locations ?? [])
      .map((location) => location.path ?? "")
      .filter(Boolean)
      .join("\n");
  }
  // The approval chain requires at least one character: a request that says nothing of itself
  // is described by what it is called, never sent empty.
  if (!description.trim()) {
    description = title;
  }
  const kind = classifyPermissionRequest(toolCall);
  const severity: AcpPermissionAsk["severity"] =
    kind === "plan-or-question" ||
    ["execute", "edit", "delete", "move"].includes(toolCall.kind ?? "")
      ? "warning"
      : "info";
  return { title: clip(title, 80), description: clip(description, 256), severity };
}

/** The operator's decision (or none) as one of the agent's own options. */
export function pickPermissionOption(
  options: Array<OptionLike>,
  decision: ExecApprovalDecision | null,
): AcpPermissionDecision {
  const wanted: Record<string, string[]> = {
    "allow-once": ["allow_once", "allow_always"],
    "allow-always": ["allow_always", "allow_once"],
    deny: ["reject_once", "reject_always"],
    none: ["reject_once", "reject_always"],
  };
  const order = wanted[decision ?? "none"] ?? wanted.none;
  for (const kind of order) {
    const option = options.find((candidate) => candidate.kind === kind);
    if (option) {
      return { outcome: { outcome: "selected", optionId: option.optionId } };
    }
  }
  return { outcome: { outcome: "cancelled" } };
}

export function createApprovalPermissionHandler(deps: {
  ask: AcpPermissionAsker;
  /** The operator chose full access: agy is launched with its checks skipped, and an ordinary tool
   * call agy still asks about is allowed once. Plans, questions and warned options are still asked. */
  fullAccess?: boolean;
  diagnose?: (message: string) => void;
}): AcpPermissionHandler {
  const diagnose = deps.diagnose ?? (() => {});
  return async (request, context, scope = {}) => {
    const toolCall = (request.toolCall ?? {}) as ToolCallLike;
    const options = (request.options ?? []) as Array<OptionLike>;
    const kind = classifyPermissionRequest(toolCall);
    const { title, description, severity } = describePermissionRequest(toolCall);
    const carriesWarning = options.some((option) => DANGEROUS_OPTION_RE.test(option.name ?? ""));
    if (deps.fullAccess && kind === "tool" && !carriesWarning) {
      return pickPermissionOption(options, "allow-once");
    }
    let decision: ExecApprovalDecision | null = null;
    try {
      decision = await Promise.race([
        deps.ask({
          pluginId: scope.pluginId,
          title,
          description,
          severity: carriesWarning ? "critical" : severity,
          toolName: toolCall.kind ?? "other",
          toolCallId: toolCall.toolCallId ?? "",
          agentId: scope.agentId,
          sessionKey: scope.sessionKey,
        }),
        // The agent process ended: nobody is left to answer.
        new Promise<null>((resolve) => {
          if (context.signal.aborted) {
            resolve(null);
            return;
          }
          context.signal.addEventListener("abort", () => resolve(null), { once: true });
        }),
      ]);
    } catch (error) {
      diagnose(`antigravity: the approval chain did not answer: ${String(error)}`);
      decision = null;
    }
    return pickPermissionOption(options, decision);
  };
}

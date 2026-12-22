import type { StepTranslator } from "./run-steps.ts";
import type { StepText, StepView } from "./types.ts";

// Appendix B: the step-line text of a folded step. Order per the spec table — the stream kinds
// first, then an item's own title (shown directly, no i18n), then the tool mapping. The object
// of a step is what the gateway already reduced into `meta` (fixture 2026-12-19); the helpers
// here only shorten it per tool (first line, hostname, file name, last key segment).

function firstLine40(target?: string): string | undefined {
  const line = (target ?? "").split("\n", 1)[0]?.trim();
  return line ? line.slice(0, 40) : undefined;
}

function first40(target?: string): string | undefined {
  const text = (target ?? "").trim();
  return text ? text.slice(0, 40) : undefined;
}

function hostnameOf(target?: string): string | undefined {
  const text = (target ?? "").trim();
  if (!text) {
    return undefined;
  }
  try {
    return new URL(text.includes("://") ? text : `https://${text}`).hostname;
  } catch {
    return text;
  }
}

function lastSegment(target?: string): string | undefined {
  const text = (target ?? "").trim();
  return text ? text.split(":").pop() : undefined;
}

function baseName(target?: string): string | undefined {
  const text = (target ?? "").trim();
  return text ? text.split(/[\\/]/).pop() : undefined;
}

type ToolText = { key: string; target?: (target?: string) => string | undefined };

const TOOL_TEXT: Record<string, ToolText> = {
  exec: { key: "step.tool.exec", target: firstLine40 },
  process: { key: "step.tool.process" },
  browser: { key: "step.tool.browser", target: hostnameOf },
  web_search: { key: "step.tool.search", target: first40 },
  web_fetch: { key: "step.tool.fetch", target: hostnameOf },
  sessions_spawn: { key: "step.tool.spawn", target: first40 },
  sessions_send: { key: "step.tool.send", target: lastSegment },
  image_generate: { key: "step.tool.image" },
  canvas: { key: "step.tool.canvas" },
  cron: { key: "step.tool.cron" },
  tts: { key: "step.tool.tts" },
  pdf: { key: "step.tool.pdf", target: baseName },
  read: { key: "step.tool.read", target: baseName },
  write: { key: "step.tool.write", target: baseName },
  edit: { key: "step.tool.edit", target: baseName },
};

/** The arguments each tool's line names; the first one present is the object. */
const TOOL_ARGS: Record<string, readonly string[]> = {
  exec: ["command"],
  process: ["action"],
  browser: ["url"],
  web_search: ["query"],
  web_fetch: ["url"],
  sessions_spawn: ["label", "agentId"],
  sessions_send: ["sessionKey", "agentId", "label"],
  pdf: ["path"],
  read: ["path"],
  write: ["path"],
  edit: ["path"],
};

/**
 * The verb of a tool call's own row (spec §14.5) says what the call was, not that it is going
 * on — the row's own marker says that: 「读取 docs/release.md」, 「运行 pnpm test」.
 */
const TOOL_VERB: Record<string, ToolText> = {
  exec: { key: "work.verbExec", target: firstLine40 },
  process: { key: "work.verbProcess" },
  browser: { key: "work.verbBrowser", target: hostnameOf },
  web_search: { key: "work.verbSearch", target: first40 },
  web_fetch: { key: "work.verbFetch", target: hostnameOf },
  sessions_spawn: { key: "work.verbSpawn", target: first40 },
  sessions_send: { key: "work.verbSend", target: lastSegment },
  image_generate: { key: "work.verbImage" },
  canvas: { key: "work.verbCanvas" },
  cron: { key: "work.verbCron" },
  tts: { key: "work.verbTts" },
  pdf: { key: "work.verbPdf", target: baseName },
  read: { key: "work.verbRead", target: baseName },
  write: { key: "work.verbWrite", target: baseName },
  edit: { key: "work.verbEdit", target: baseName },
};

/**
 * A tool call's line from its name and its own arguments (spec §14.5) — 「读取 docs/release.md」,
 * 「运行 pnpm test」, 「搜索 "glm-5.3"」. The same table the step fold uses; there the object is
 * the gateway's shortened `meta`, here it is what the call actually said, so a block read off
 * the rows words its tools the way the live one did.
 */
export function toolTextOf(name: string, args: Record<string, unknown> | null): StepText {
  const verb = TOOL_VERB[name];
  if (!verb) {
    return { type: "i18n", key: "work.verbUnknown", target: name || undefined };
  }
  const keys = TOOL_ARGS[name] ?? [];
  const raw = args
    ? keys
        .map((key) => args[key])
        .find((value): value is string => typeof value === "string" && value !== "")
    : undefined;
  return {
    type: "i18n",
    key: verb.key,
    target: verb.target?.(typeof raw === "string" ? raw : undefined),
  };
}

const KIND_KEYS: Partial<Record<StepView["kind"], string>> = {
  thinking: "step.thinking",
  text: "step.reply",
  compaction: "step.compaction",
  plan: "step.plan",
  patch: "step.patch",
};

/** The step line of one folded step (appendix B). */
export function stepTextForStep(step: StepView): StepText {
  const kindKey = KIND_KEYS[step.kind];
  if (kindKey) {
    // A patch names the files it touches (often several); no basename shortening.
    return { type: "i18n", key: kindKey, target: step.kind === "patch" ? step.target : undefined };
  }
  // An item with a title shows the title directly (appendix B row 7).
  if (step.title) {
    return { type: "raw", text: step.title };
  }
  const mapping = step.toolName ? TOOL_TEXT[step.toolName] : undefined;
  if (mapping) {
    return { type: "i18n", key: mapping.key, target: mapping.target?.(step.target) };
  }
  return { type: "i18n", key: "step.tool.unknown", target: step.toolName };
}

/** Renders a step line as plain text: `运行 node bench.mjs` / the item's raw title. */
export function stepLineText(stepText: StepText | null, t: StepTranslator): string {
  if (!stepText) {
    return t("step.generic");
  }
  if (stepText.type === "raw") {
    return stepText.text;
  }
  const verb = t(stepText.key);
  return stepText.target ? `${verb} ${stepText.target}` : verb;
}

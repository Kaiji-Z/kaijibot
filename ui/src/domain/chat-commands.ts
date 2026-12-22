// The slash-command panel's static table (spec 5.6 / §6.1): every built-in command with a
// one-line description, so the UI can fill the input box without typing. Pass-through commands
// are sent verbatim (the gateway's executor runs them); the locally handled ones are marked so
// the composer knows. §9.13's parity test against `buildBuiltinChatCommands()` lands with the
// 系统 cards (T5); this table is written from the §6.1 清点 of 2026-12-19.
//
// A description lives in the locale files as `composer.cmd.<name>`, in both languages: the
// table used to carry Chinese literals only, and the English UI showed Chinese command help
// (review 2026-12-23).

export type ChatCommand = {
  name: string;
  /** The i18n key of the one-line description shown in the panel. */
  descKey: string;
  category: "status" | "tools" | "management" | "session" | "media" | "options";
  /** The composer handles it locally instead of sending the text (spec §5.6 交互规则). */
  local?: boolean;
};

function command(name: string, category: ChatCommand["category"], local?: true): ChatCommand {
  return { name, descKey: `composer.cmd.${name}`, category, ...(local ? { local: true } : {}) };
}

export const CHAT_COMMANDS: ChatCommand[] = [
  command("help", "status"),
  command("commands", "status"),
  command("status", "status"),
  command("tools", "status"),
  command("tasks", "status"),
  command("context", "status"),
  command("usage", "options"),
  command("whoami", "status"),
  command("skill", "tools"),
  command("btw", "tools"),
  command("export-session", "status"),
  command("tts", "media"),
  command("approve", "management"),
  command("agents", "management"),
  command("kill", "management"),
  command("steer", "management"),
  command("config", "management"),
  command("mcp", "management"),
  command("plugins", "management"),
  command("debug", "management"),
  command("session", "session"),
  command("subagents", "management"),
  command("focus", "management"),
  command("unfocus", "management"),
  command("stop", "session", true),
  command("restart", "tools"),
  command("activation", "management"),
  command("send", "management"),
  command("reset", "session", true),
  command("new", "session", true),
  command("model", "options", true),
  command("think", "options", true),
  command("allowlist", "management"),
  command("acp", "tools"),
  command("compact", "session"),
  command("verbose", "options"),
  command("fast", "options"),
  command("reasoning", "options"),
  command("elevated", "management"),
  command("exec", "tools"),
  command("models", "options"),
  command("queue", "session"),
  command("bash", "tools"),
];

export const THINK_LEVELS = ["auto", "low", "medium", "high", "max"] as const;

/** The commands whose name or description starts with the query. `describe` gives the words of
 *  the page's language; without one the key itself is searched. */
export function searchChatCommands(
  query: string,
  describe: (command: ChatCommand) => string = (entry) => entry.descKey,
): ChatCommand[] {
  const q = query.trim().replace(/^\//, "").toLowerCase();
  if (!q) {
    return CHAT_COMMANDS;
  }
  return CHAT_COMMANDS.filter(
    (entry) => entry.name.startsWith(q) || describe(entry).toLowerCase().includes(q),
  );
}

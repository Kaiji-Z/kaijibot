// The slash-command panel's static table (spec 5.6 / §6.1): every built-in command with a
// one-line description, so the UI can fill the input box without typing. Pass-through commands
// are sent verbatim (the gateway's executor runs them); the locally handled ones are marked so
// the composer knows. §9.13's parity test against `buildBuiltinChatCommands()` lands with the
// 系统 cards (T5); this table is written from the §6.1 清点 of 2026-12-19.

export type ChatCommand = {
  name: string;
  /** zh-CN description shown in the panel (the panel is zh-first, appendix E). */
  desc: string;
  category: "status" | "tools" | "management" | "session" | "media" | "options";
  /** The composer handles it locally instead of sending the text (spec §5.6 交互规则). */
  local?: boolean;
};

export const CHAT_COMMANDS: ChatCommand[] = [
  { name: "help", desc: "列出全部命令", category: "status" },
  { name: "commands", desc: "列出全部命令", category: "status" },
  { name: "status", desc: "当前会话与模型状态", category: "status" },
  { name: "tools", desc: "本 bot 可用的工具", category: "status" },
  { name: "tasks", desc: "任务清单", category: "status" },
  { name: "context", desc: "上下文用量", category: "status" },
  { name: "usage", desc: "token 用量与费用", category: "options" },
  { name: "whoami", desc: "我是谁（连接身份）", category: "status" },
  { name: "skill", desc: "调用一个技能（skill <名字>）", category: "tools" },
  { name: "btw", desc: "随口一问，不打断主线", category: "tools" },
  { name: "export-session", desc: "导出这段对话", category: "status" },
  { name: "tts", desc: "把回复转成语音", category: "media" },
  { name: "approve", desc: "批准一条待审批的命令", category: "management" },
  { name: "agents", desc: "列出所有 bot", category: "management" },
  { name: "kill", desc: "结束一个运行或子任务", category: "management" },
  { name: "steer", desc: "给正在进行的运行补一句", category: "management" },
  { name: "config", desc: "查看或修改配置", category: "management" },
  { name: "mcp", desc: "MCP 服务器管理", category: "management" },
  { name: "plugins", desc: "插件管理", category: "management" },
  { name: "debug", desc: "调试开关", category: "management" },
  { name: "session", desc: "会话级设置（session <…>）", category: "session" },
  { name: "subagents", desc: "子任务查看与管理", category: "management" },
  { name: "focus", desc: "绑定一个会话", category: "management" },
  { name: "unfocus", desc: "解绑会话", category: "management" },
  { name: "stop", desc: "停止当前运行", category: "session", local: true },
  { name: "restart", desc: "重启网关", category: "tools" },
  { name: "activation", desc: "渠道激活方式", category: "management" },
  { name: "send", desc: "发送策略", category: "management" },
  { name: "reset", desc: "清空上下文", category: "session", local: true },
  { name: "new", desc: "新话题（同一会话，换一段）", category: "session", local: true },
  { name: "model", desc: "切换模型（model <模型>）", category: "options", local: true },
  {
    name: "think",
    desc: "思考档位（think <auto|low|medium|high|max>）",
    category: "options",
    local: true,
  },
  { name: "allowlist", desc: "命令白名单管理", category: "management" },
  { name: "acp", desc: "ACP 桥接状态", category: "tools" },
  { name: "compact", desc: "立即压缩上下文", category: "session" },
  { name: "verbose", desc: "详细输出开关", category: "options" },
  { name: "fast", desc: "快速档（低延迟模型）", category: "options" },
  { name: "reasoning", desc: "推理档位", category: "options" },
  { name: "elevated", desc: "提权执行", category: "management" },
  { name: "exec", desc: "执行命令（走审批策略）", category: "tools" },
  { name: "models", desc: "列出可选模型", category: "options" },
  { name: "queue", desc: "查看排队消息", category: "session" },
  { name: "bash", desc: "在工作区跑一条命令", category: "tools" },
];

export const THINK_LEVELS = ["auto", "low", "medium", "high", "max"] as const;

export function searchChatCommands(query: string): ChatCommand[] {
  const q = query.trim().replace(/^\//, "").toLowerCase();
  if (!q) {
    return CHAT_COMMANDS;
  }
  return CHAT_COMMANDS.filter((command) => command.name.startsWith(q) || command.desc.includes(q));
}

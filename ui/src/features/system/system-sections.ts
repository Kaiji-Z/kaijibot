// The system page's table of contents (spec §5.9, §14.3): six groups, twenty-five sections,
// and for each what it is for and which gateway methods its screens call. Pure data — the page,
// the selector column and the details column all read it.

export type SystemGroup =
  | "everyday"
  | "automation"
  | "maintenance"
  | "access"
  | "diagnostics"
  | "advanced";

/** The groups in the order of the list and of the selector column. */
export const SYSTEM_GROUPS: readonly SystemGroup[] = [
  "everyday",
  "automation",
  "maintenance",
  "access",
  "diagnostics",
  // 2027-01-01 (the 系统 page review): the developer pages, folded at the end of the list.
  "advanced",
];

export const GROUP_LABEL_KEYS: Readonly<Record<SystemGroup, string>> = {
  everyday: "system.group.everyday",
  automation: "system.group.automation",
  maintenance: "system.group.maintenance",
  access: "system.group.access",
  diagnostics: "system.group.diagnostics",
  advanced: "system.group.advanced",
};

export type SystemSection = {
  id: string;
  labelKey: string;
  group: SystemGroup;
};

export const SYSTEM_SECTIONS: readonly SystemSection[] = [
  { id: "overview", labelKey: "system.section.overview", group: "everyday" },
  { id: "bots", labelKey: "system.section.bots", group: "everyday" },
  { id: "models", labelKey: "system.section.models", group: "everyday" },
  { id: "usage", labelKey: "system.section.usage", group: "everyday" },
  { id: "tasks", labelKey: "system.section.tasks", group: "everyday" },
  { id: "skills", labelKey: "system.section.skills", group: "everyday" },
  { id: "cognitive", labelKey: "system.section.cognitive", group: "everyday" },
  { id: "users", labelKey: "system.section.users", group: "everyday" },
  { id: "cron", labelKey: "system.section.cron", group: "automation" },
  { id: "history", labelKey: "system.section.history", group: "automation" },
  { id: "dialogues", labelKey: "system.section.dialogues", group: "automation" },
  { id: "update", labelKey: "system.section.update", group: "maintenance" },
  { id: "wizard", labelKey: "system.section.wizard", group: "maintenance" },
  { id: "devices", labelKey: "system.section.devices", group: "access" },
  { id: "coordination", labelKey: "system.section.coordination", group: "access" },
  { id: "channels", labelKey: "system.section.channels", group: "access" },
  { id: "voice", labelKey: "system.section.voice", group: "access" },
  { id: "security", labelKey: "system.section.security", group: "access" },
  { id: "plugins", labelKey: "system.section.plugins", group: "access" },
  { id: "heartbeat", labelKey: "system.section.heartbeat", group: "access" },
  { id: "nodes", labelKey: "system.section.nodes", group: "access" },
  { id: "secrets", labelKey: "system.section.secrets", group: "access" },
  { id: "logs", labelKey: "system.section.logs", group: "diagnostics" },
  { id: "config", labelKey: "system.section.config", group: "advanced" },
  { id: "console", labelKey: "system.section.console", group: "advanced" },
];

/** The group whose pages stand folded at the end of the list until asked for. */
export const FOLDED_GROUP: SystemGroup = "advanced";

/**
 * The 常用 row (2027-01-01): what a person opens most days, ahead of the groups — the list is
 * two screens long on a phone, and 「安全」 (the command permission) stood eighteenth.
 */
export const QUICK_SECTIONS: readonly string[] = [
  "overview",
  "bots",
  "models",
  "cognitive",
  "security",
];

export function isQuickSection(id: string | null | undefined): boolean {
  return id != null && QUICK_SECTIONS.includes(id);
}

export function sectionsOf(group: SystemGroup): readonly SystemSection[] {
  return SYSTEM_SECTIONS.filter((entry) => entry.group === group);
}

/** What opens when the tab is arrived at without a section and the list already stands beside
 *  the page (the medium and the wide layout). */
export const DEFAULT_SECTION: string = SYSTEM_SECTIONS[0]?.id ?? "overview";

export function sectionById(id: string | null | undefined): SystemSection | null {
  return SYSTEM_SECTIONS.find((entry) => entry.id === id) ?? null;
}

/** The i18n key of a section's one-paragraph description (the details column). */
export function sectionDescriptionKey(id: string): string {
  return `system.desc.${id}`;
}

/** The gateway methods a section's screens call — the details column offers each one by name
 *  in the console. Only what the screens really call is listed (the rest of every family stays
 *  console-only, gateway/method-notes.ts says why). */
export const SECTION_METHODS: Readonly<Record<string, readonly string[]>> = {
  overview: ["health", "cognitive.status", "doctor.memory.status"],
  bots: [
    "agents.list",
    "agents.create",
    "agents.update",
    "agents.delete",
    "agent.identity.get",
    "agents.files.list",
    "agents.files.get",
    "agents.files.set",
    "tools.effective",
    "tools.catalog",
    "models.list",
  ],
  models: [
    "models.list",
    "auth.listProviderStatus",
    "auth.listProviderAuthOptions",
    "auth.storeApiKey",
    "config.get",
    "config.patch",
  ],
  usage: ["sessions.usage", "usage.status", "usage.cost"],
  tasks: ["tasks.list", "tasks.get"],
  skills: ["skills.status", "skills.search", "skills.install", "skills.update"],
  cognitive: [
    "cognitive.persona.list",
    "cognitive.persona.detail",
    "cognitive.insights.list",
    "cognitive.insights.feedback",
    "cognitive.evolution.list",
    "cognitive.evolution.audit",
    "cognitive.corrections.list",
    "cognitive.corrections.users",
  ],
  // 系统 › 用户 (2027-01-01): rename and remove were console-only until this page.
  users: ["ui.users.list", "ui.users.create", "ui.users.rename", "ui.users.remove"],
  cron: [
    "cron.list",
    "cron.status",
    "cron.add",
    "cron.update",
    "cron.remove",
    "cron.run",
    "cron.runs",
  ],
  history: [
    "sessions.list",
    "sessions.get",
    "sessions.delete",
    "sessions.compact",
    "sessions.compaction.list",
    "sessions.compaction.branch",
    "sessions.compaction.restore",
  ],
  dialogues: ["dialogues.list", "dialogues.get"],
  config: ["config.get", "config.set", "config.apply", "config.schema", "update.run"],
  update: ["update.run"],
  wizard: ["wizard.start", "wizard.next", "wizard.cancel", "wizard.status"],
  devices: [
    "device.pair.list",
    "device.pair.approve",
    "device.pair.reject",
    "device.pair.remove",
    "node.pair.approve",
    "node.pair.reject",
  ],
  coordination: [
    "coordination.get",
    "rooms.create",
    "rooms.patch",
    "rooms.delete",
    "rooms.send",
    "config.get",
    "config.patch",
  ],
  channels: ["channels.status", "channels.logout"],
  voice: [
    "tts.status",
    "tts.enable",
    "tts.disable",
    "tts.providers",
    "tts.setProvider",
    "voicewake.get",
    "voicewake.set",
  ],
  security: ["exec.approvals.get", "exec.approvals.set", "config.get"],
  plugins: ["config.get", "config.patch"],
  heartbeat: ["last-heartbeat", "set-heartbeats"],
  nodes: [
    "node.list",
    "node.describe",
    "node.rename",
    "node.pair.list",
    "node.pair.approve",
    "node.pair.reject",
  ],
  secrets: ["secrets.resolve", "secrets.reload"],
  logs: ["logs.tail"],
  console: [],
};

/** Every method named above — the coverage test's floor that each one is a real note entry. */
export const ALL_SECTION_METHODS: readonly string[] = [
  ...new Set(Object.values(SECTION_METHODS).flat()),
].toSorted();

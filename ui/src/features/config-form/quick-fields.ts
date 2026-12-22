// Quick-field entries ported from the old Control UI (ui/src/ui/views/config-quick-fields.ts,
// 2026-12-20). The old file rendered each entry with bespoke Lit templates; the definitions
// (path/label/description/section + default-on semantics + the two option lists) are pure and
// live here — the React ConfigSection renders toggles and selects from them generically.

export type QuickFieldKind = "toggle" | "select" | "model";

export type QuickFieldEntry = {
  path: string[];
  labelKey: string;
  descKey: string;
  kind: QuickFieldKind;
  /** Toggle semantics: undefined config value renders as ON when true (old renderToggleAtPath). */
  defaultOn: boolean;
  options?: Array<{ value: string; labelKey: string }>;
};

export const COMPACTION_MODE_OPTIONS = [
  { value: "default", labelKey: "config.quick.compactionDefault" },
  { value: "safeguard", labelKey: "config.quick.compactionSafeguard" },
] as const;

export const QUICK_FIELDS: readonly QuickFieldEntry[] = [
  {
    path: ["cognitive", "enabled"],
    labelKey: "config.quick.cognitive",
    descKey: "config.quick.cognitiveDesc",
    kind: "toggle",
    defaultOn: true,
  },
  {
    path: ["memory", "consolidation", "enabled"],
    labelKey: "config.quick.consolidation",
    descKey: "config.quick.consolidationDesc",
    kind: "toggle",
    defaultOn: true,
  },
  {
    path: ["agents", "defaults", "compaction", "memoryFlush", "enabled"],
    labelKey: "config.quick.memoryFlush",
    descKey: "config.quick.memoryFlushDesc",
    kind: "toggle",
    defaultOn: false,
  },
  {
    path: ["tools", "loopDetection", "enabled"],
    labelKey: "config.quick.loopDetection",
    descKey: "config.quick.loopDetectionDesc",
    kind: "toggle",
    defaultOn: true,
  },
  {
    path: ["tools", "web", "search", "enabled"],
    labelKey: "config.quick.webSearch",
    descKey: "config.quick.webSearchDesc",
    kind: "toggle",
    defaultOn: true,
  },
  {
    path: ["tools", "media", "image", "enabled"],
    labelKey: "config.quick.imageUnderstanding",
    descKey: "config.quick.imageUnderstandingDesc",
    kind: "toggle",
    defaultOn: true,
  },
  {
    path: ["plugins", "entries", "knowledge-wiki", "config", "enabled"],
    labelKey: "config.quick.knowledgeWiki",
    descKey: "config.quick.knowledgeWikiDesc",
    kind: "toggle",
    defaultOn: true,
  },
  {
    path: ["plugins", "entries", "kindle-portal", "enabled"],
    labelKey: "config.quick.kindlePortal",
    descKey: "config.quick.kindlePortalDesc",
    kind: "toggle",
    defaultOn: true,
  },
  {
    path: ["agents", "defaults", "compaction", "mode"],
    labelKey: "config.quick.compactionMode",
    descKey: "config.quick.compactionModeDesc",
    kind: "select",
    defaultOn: false,
    options: [...COMPACTION_MODE_OPTIONS],
  },
  {
    path: ["cognitive", "insight", "inferenceModel"],
    labelKey: "config.quick.insightModel",
    descKey: "config.quick.insightModelDesc",
    kind: "model",
    defaultOn: false,
  },
];

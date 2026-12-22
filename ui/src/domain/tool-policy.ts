// Tool override matching for the bot tools tab (T5.2). The gateway's full policy compiler
// (src/agents/tool-policy-shared.ts + tool-catalog.ts) stays the authority — the UI only needs
// a preview of what a profile + alsoAllow/deny override set means for a catalog tool. Deviation
// from the old UI (documented in evidence R24): override list entries match by normalized exact
// name or "*", not by regex patterns; group tokens (e.g. group:files) are kept as-is and match
// nothing here. Base membership for a profile comes from the catalog's own per-tool
// defaultProfiles, so no profile policy table is duplicated client-side.

const TOOL_NAME_ALIASES: Record<string, string> = {
  bash: "exec",
  "apply-patch": "apply_patch",
};

export function normalizeToolName(name: string): string {
  const normalized = name.trim().toLowerCase();
  return TOOL_NAME_ALIASES[normalized] ?? normalized;
}

/** One catalog entry the tools tab renders. */
export type CatalogTool = {
  id: string;
  label: string;
  description: string;
  source?: string;
  pluginId?: string;
  optional?: boolean;
  defaultProfiles?: string[];
};

export type EntryToolOverrides = {
  profile?: string;
  allow?: string[];
  alsoAllow?: string[];
  deny?: string[];
};

function matchesOverrideList(toolId: string, list: string[] | undefined): boolean {
  if (!Array.isArray(list) || list.length === 0) {
    return false;
  }
  const normalized = normalizeToolName(toolId);
  for (const raw of list) {
    const value = normalizeToolName(raw);
    if (value === "*" || value === normalized) {
      return true;
    }
    // apply_patch is the exec family's patcher — an exec allowance covers it.
    if (normalized === "apply_patch" && value === "exec") {
      return true;
    }
  }
  return false;
}

/** Whether a catalog tool is enabled under the entry's effective overrides. The profile the
 *  entry inherits (globalTools.profile) counts when the entry has none — the gateway resolves
 *  `entry.profile ?? global.profile` (pi-tools.policy.ts), and ignoring it made the preview
 *  show every tool enabled under an inherited minimal profile (review finding). */
export function toolAllowedOf(
  tool: CatalogTool,
  overrides: EntryToolOverrides,
  inheritedProfile?: string,
): boolean {
  const effectiveProfile = overrides.profile ?? inheritedProfile;
  const deny = matchesOverrideList(tool.id, overrides.deny);
  if (deny) {
    return false;
  }
  if (matchesOverrideList(tool.id, overrides.allow)) {
    return true;
  }
  const base =
    effectiveProfile && tool.defaultProfiles?.length
      ? tool.defaultProfiles.includes(effectiveProfile)
      : true;
  return base || matchesOverrideList(tool.id, overrides.alsoAllow);
}

/** Normalizes an override toggle into the next {alsoAllow, deny} pair (profile untouched). */
export function nextOverrideLists(
  overrides: EntryToolOverrides,
  tools: readonly CatalogTool[],
  toolId: string,
  enabled: boolean,
  inheritedProfile?: string,
): { alsoAllow: string[]; deny: string[] } {
  const alsoAllow = new Set((overrides.alsoAllow ?? []).map(normalizeToolName).filter(Boolean));
  const deny = new Set((overrides.deny ?? []).map(normalizeToolName).filter(Boolean));
  const normalized = normalizeToolName(toolId);
  const effectiveProfile = overrides.profile ?? inheritedProfile;
  const base =
    effectiveProfile && toolId && tools.find((tool) => normalizeToolName(tool.id) === normalized)
      ? (tools
          .find((tool) => normalizeToolName(tool.id) === normalized)
          ?.defaultProfiles?.includes(effectiveProfile) ?? false)
      : true;
  if (enabled) {
    deny.delete(normalized);
    // Not when the entry's allow list already admits it — 「Enable all」 leaves `allow: ["*"]`,
    // and allow beside alsoAllow is a combination the gateway's config validator refuses, so
    // the save came back as a validation error (review 2026-12-23).
    if (!base && !matchesOverrideList(toolId, overrides.allow)) {
      alsoAllow.add(normalized);
    }
  } else {
    alsoAllow.delete(normalized);
    deny.add(normalized);
  }
  return { alsoAllow: [...alsoAllow], deny: [...deny] };
}

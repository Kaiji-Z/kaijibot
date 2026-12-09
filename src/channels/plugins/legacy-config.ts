import type { LegacyConfigRule } from "../../config/legacy.shared.js";
import { listPluginDoctorLegacyConfigRules } from "../../plugins/doctor-contract-registry.js";
import { getBootstrapChannelPlugin } from "./bootstrap-registry.js";
import { getBundledChannelDeclaredDoctor } from "./bundled.js";
import type { ChannelId } from "./types.js";

function collectConfiguredChannelIds(raw: unknown): ChannelId[] {
  if (!raw || typeof raw !== "object") {
    return [];
  }
  const channels = (raw as { channels?: unknown }).channels;
  if (!channels || typeof channels !== "object" || Array.isArray(channels)) {
    return [];
  }
  return Object.keys(channels)
    .filter((channelId) => channelId !== "defaults")
    .map((channelId) => channelId as ChannelId);
}

function resolveChannelLegacyConfigRules(channelId: ChannelId): LegacyConfigRule[] {
  // A bundled channel's entry states its doctor up front: that the plugin has none, or the
  // rules it reports. Loading the plugin to find out costs as much as the plugin's whole runtime.
  const declared = getBundledChannelDeclaredDoctor(channelId);
  if (declared === null) {
    return [];
  }
  if (declared) {
    return [...declared.legacyConfigRules];
  }
  const plugin = getBootstrapChannelPlugin(channelId);
  return plugin?.doctor?.legacyConfigRules ?? [];
}

export function collectChannelLegacyConfigRules(raw?: unknown): LegacyConfigRule[] {
  const channelIds = collectConfiguredChannelIds(raw);
  const rules: LegacyConfigRule[] = [];
  for (const channelId of channelIds) {
    rules.push(...resolveChannelLegacyConfigRules(channelId));
  }
  rules.push(...listPluginDoctorLegacyConfigRules({ pluginIds: channelIds }));

  const seen = new Set<string>();
  return rules.filter((rule) => {
    const key = `${rule.path.join(".")}::${rule.message}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

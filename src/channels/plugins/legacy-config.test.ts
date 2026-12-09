import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LegacyConfigRule } from "../../config/legacy.shared.js";
import type { BundledChannelEntryDoctor } from "../../plugin-sdk/channel-entry-contract.js";
import type { ChannelDoctorAdapter } from "./types.adapters.js";
import type { ChannelPlugin } from "./types.js";

type DeclaredDoctor = BundledChannelEntryDoctor | null;

const state = vi.hoisted(() => ({
  declaredDoctor: undefined as DeclaredDoctor | undefined,
  pluginDoctor: undefined as ChannelDoctorAdapter | undefined,
  pluginDoctorRules: [] as LegacyConfigRule[],
}));

vi.mock("./bootstrap-registry.js", () => ({
  getBootstrapChannelPlugin: vi.fn(
    () =>
      ({
        id: "loaded",
        ...(state.pluginDoctor ? { doctor: state.pluginDoctor } : {}),
      }) as ChannelPlugin,
  ),
}));

// What the registry states for every channel. It answers undefined when an entry states nothing
// and when the legacy switch is set; both are the same case for the rules.
vi.mock("./bundled.js", () => ({
  getBundledChannelDeclaredDoctor: vi.fn(() => state.declaredDoctor),
}));

vi.mock("../../plugins/doctor-contract-registry.js", () => ({
  listPluginDoctorLegacyConfigRules: vi.fn(() => state.pluginDoctorRules),
}));

import { listPluginDoctorLegacyConfigRules } from "../../plugins/doctor-contract-registry.js";
import { getBootstrapChannelPlugin } from "./bootstrap-registry.js";
import { collectChannelLegacyConfigRules } from "./legacy-config.js";

const DECLARED_RULE: LegacyConfigRule = {
  path: ["channels", "declared"],
  message: "declared rule",
  match: () => true,
};
const PLUGIN_RULE: LegacyConfigRule = {
  path: ["channels", "declared"],
  message: "plugin rule",
};
const PLUGIN_DOCTOR_RULE: LegacyConfigRule = {
  path: ["plugins", "entries", "demo"],
  message: "plugin doctor rule",
};

beforeEach(() => {
  state.declaredDoctor = undefined;
  state.pluginDoctor = undefined;
  state.pluginDoctorRules = [];
  vi.mocked(getBootstrapChannelPlugin).mockClear();
  vi.mocked(listPluginDoctorLegacyConfigRules).mockClear();
});

describe("collectChannelLegacyConfigRules", () => {
  it("takes the rules a bundled channel entry declares, without loading the plugin", () => {
    state.declaredDoctor = { legacyConfigRules: [DECLARED_RULE] };

    expect(collectChannelLegacyConfigRules({ channels: { declared: {} } })).toEqual([
      DECLARED_RULE,
    ]);
    expect(getBootstrapChannelPlugin).not.toHaveBeenCalled();
  });

  it("settles a channel whose entry declares no rules without loading the plugin", () => {
    state.declaredDoctor = { legacyConfigRules: [] };
    // What loading the plugin would have reported; the entry's statement is what counts.
    state.pluginDoctor = { legacyConfigRules: [PLUGIN_RULE] };

    expect(collectChannelLegacyConfigRules({ channels: { declared: {} } })).toEqual([]);
    expect(getBootstrapChannelPlugin).not.toHaveBeenCalled();
  });

  it("settles a channel whose entry states its plugin has no doctor without loading it", () => {
    state.declaredDoctor = null;
    state.pluginDoctor = { legacyConfigRules: [PLUGIN_RULE] };

    expect(collectChannelLegacyConfigRules({ channels: { declared: {} } })).toEqual([]);
    expect(getBootstrapChannelPlugin).not.toHaveBeenCalled();
  });

  it("loads the channel plugin when its entry states nothing", () => {
    state.pluginDoctor = { legacyConfigRules: [PLUGIN_RULE] };

    expect(collectChannelLegacyConfigRules({ channels: { undeclared: {} } })).toEqual([
      PLUGIN_RULE,
    ]);
    expect(getBootstrapChannelPlugin).toHaveBeenCalledWith("undeclared");
  });

  it("still collects nothing for a channel that has no plugin", () => {
    vi.mocked(getBootstrapChannelPlugin).mockReturnValueOnce(undefined);

    expect(collectChannelLegacyConfigRules({ channels: { undeclared: {} } })).toEqual([]);
    expect(getBootstrapChannelPlugin).toHaveBeenCalledWith("undeclared");
  });

  it("still merges the plugin doctor rules and drops duplicates", () => {
    state.declaredDoctor = { legacyConfigRules: [DECLARED_RULE] };
    state.pluginDoctorRules = [DECLARED_RULE, PLUGIN_DOCTOR_RULE];

    expect(collectChannelLegacyConfigRules({ channels: { declared: {} } })).toEqual([
      DECLARED_RULE,
      PLUGIN_DOCTOR_RULE,
    ]);
  });

  it("collects nothing from a config without channel entries", () => {
    expect(collectChannelLegacyConfigRules({})).toEqual([]);
    expect(collectChannelLegacyConfigRules(undefined)).toEqual([]);
    expect(collectChannelLegacyConfigRules({ channels: "not-an-object" })).toEqual([]);
    expect(getBootstrapChannelPlugin).not.toHaveBeenCalled();
  });
});

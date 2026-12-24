import { describe } from "vitest";
import { getBundledChannelPlugin } from "../../../../src/channels/plugins/bundled.js";
import { installChannelSetupContractSuite } from "../../../../test/helpers/channels/registry-contract-suites.js";
import { getSetupContractRegistry } from "../../../../test/helpers/channels/registry-setup-status.js";

// The contract registries cover upstream-only bundled plugins (slack,
// mattermost, line) — skip while none of them ships in KaijiBot.
const setupContractEntries = ["slack", "mattermost", "line"].some((id) =>
  getBundledChannelPlugin(id),
)
  ? getSetupContractRegistry()
  : [];

for (const entry of setupContractEntries) {
  describe(`${entry.id} setup contract`, () => {
    installChannelSetupContractSuite({
      plugin: entry.plugin,
      cases: entry.cases as never,
    });
  });
}

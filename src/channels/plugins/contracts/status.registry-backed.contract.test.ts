import { describe } from "vitest";
import { getBundledChannelPlugin } from "../../../../src/channels/plugins/bundled.js";
import { installChannelStatusContractSuite } from "../../../../test/helpers/channels/registry-contract-suites.js";
import { getStatusContractRegistry } from "../../../../test/helpers/channels/registry-setup-status.js";

// The contract registries cover upstream-only bundled plugins (slack,
// mattermost, line) — skip while none of them ships in KaijiBot.
const statusContractEntries = ["slack", "mattermost", "line"].some((id) =>
  getBundledChannelPlugin(id),
)
  ? getStatusContractRegistry()
  : [];

for (const entry of statusContractEntries) {
  describe(`${entry.id} status contract`, () => {
    installChannelStatusContractSuite({
      plugin: entry.plugin,
      cases: entry.cases as never,
    });
  });
}

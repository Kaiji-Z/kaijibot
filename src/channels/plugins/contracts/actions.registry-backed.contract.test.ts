import { describe } from "vitest";
import { getBundledChannelPlugin } from "../../../../src/channels/plugins/bundled.js";
import { getActionContractRegistry } from "../../../../test/helpers/channels/registry-actions.js";
import { installChannelActionsContractSuite } from "../../../../test/helpers/channels/registry-contract-suites.js";

// The contract registry covers upstream-only bundled plugins (slack,
// mattermost, telegram, discord) — skip while none of them ships in KaijiBot.
const actionContractEntries = ["slack", "mattermost", "telegram", "discord"].some((id) =>
  getBundledChannelPlugin(id),
)
  ? getActionContractRegistry()
  : [];

for (const entry of actionContractEntries) {
  describe(`${entry.id} actions contract`, () => {
    installChannelActionsContractSuite({
      plugin: entry.plugin,
      cases: entry.cases as never,
      unsupportedAction: entry.unsupportedAction as never,
    });
  });
}

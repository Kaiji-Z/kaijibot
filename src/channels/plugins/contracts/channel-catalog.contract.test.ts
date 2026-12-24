import { getChannelPluginCatalogEntry } from "../../../../src/channels/plugins/catalog.js";
import {
  describeBundledMetadataOnlyChannelCatalogContract,
  describeChannelCatalogEntryContract,
  describeOfficialFallbackChannelCatalogContract,
} from "../../../../test/helpers/channels/channel-catalog-contract.js";

// msteams ships only with upstream KaijiBot forks — skip its catalog contract
// while the bundled catalog has no msteams entry.
if (getChannelPluginCatalogEntry("msteams")) {
  describeChannelCatalogEntryContract({
    channelId: "msteams",
    npmSpec: "@kaijibot/msteams",
    alias: "teams",
  });
}

const whatsappMeta = {
  id: "whatsapp",
  label: "WhatsApp",
  selectionLabel: "WhatsApp (QR link)",
  detailLabel: "WhatsApp Web",
  docsPath: "/channels/whatsapp",
  blurb: "works with your own number; recommend a separate phone + eSIM.",
};

describeBundledMetadataOnlyChannelCatalogContract({
  pluginId: "whatsapp",
  packageName: "@kaijibot/whatsapp",
  npmSpec: "@kaijibot/whatsapp",
  meta: whatsappMeta,
  defaultChoice: "npm",
});

describeOfficialFallbackChannelCatalogContract({
  channelId: "whatsapp",
  npmSpec: "@kaijibot/whatsapp",
  meta: whatsappMeta,
  packageName: "@kaijibot/whatsapp",
  pluginId: "whatsapp",
  externalNpmSpec: "@vendor/whatsapp-fork",
  externalLabel: "WhatsApp Fork",
});

import {
  createWebSearchProviderContractFields,
  type WebSearchProviderPlugin,
} from "kaijibot/plugin-sdk/provider-web-search-config-contract";

export function createExaWebSearchProvider(): WebSearchProviderPlugin {
  const credentialPath = "plugins.entries.exa.config.webSearch.apiKey";

  return {
    id: "exa",
    label: "Exa Search",
    hint: "Neural + keyword search with date filters and content extraction",
    onboardingScopes: ["text-inference"],
    credentialLabel: "Exa API key",
    envVars: ["EXA_API_KEY"],
    placeholder: "exa-...",
    signupUrl: "https://exa.ai/",
    docsUrl: "https://gitee.com/kaiji1126/kaijibot/blob/main/docs/tools/web.md",
    autoDetectOrder: 65,
    credentialPath,
    ...createWebSearchProviderContractFields({
      credentialPath,
      searchCredential: { type: "scoped", scopeId: "exa" },
      configuredCredential: { pluginId: "exa" },
    }),
    createTool: () => null,
  };
}

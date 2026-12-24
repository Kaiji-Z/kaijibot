import {
  createWebSearchProviderContractFields,
  type WebSearchProviderPlugin,
} from "kaijibot/plugin-sdk/provider-web-search-config-contract";

export function createTavilyWebSearchProvider(): WebSearchProviderPlugin {
  const credentialPath = "plugins.entries.tavily.config.webSearch.apiKey";

  return {
    id: "tavily",
    label: "Tavily Search",
    hint: "Structured results with domain filters and AI answer summaries",
    onboardingScopes: ["text-inference"],
    credentialLabel: "Tavily API key",
    envVars: ["TAVILY_API_KEY"],
    placeholder: "tvly-...",
    signupUrl: "https://tavily.com/",
    docsUrl: "https://gitee.com/kaiji1126/kaijibot/blob/main/docs/tools/tavily.md",
    autoDetectOrder: 70,
    credentialPath,
    ...createWebSearchProviderContractFields({
      credentialPath,
      searchCredential: { type: "scoped", scopeId: "tavily" },
      configuredCredential: { pluginId: "tavily" },
    }),
    createTool: () => null,
  };
}

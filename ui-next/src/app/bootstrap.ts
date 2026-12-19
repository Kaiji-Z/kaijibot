import { applyDeepLink, parseDeepLink, type DeepLinkPlan } from "../domain/deep-link.ts";
import {
  loadGatewayUrlOverride,
  resolveGatewayUrl,
  saveGatewayUrlOverride,
} from "../gateway/gateway-url.ts";
import { saveGatewayToken } from "../gateway/token-store.ts";
import { configureGatewayConnection, type ConnectionHooks } from "./gateway-connection.ts";
import { resolveLocation } from "./router.ts";

// Runs once before the first render: read the deep link out of the address, keep the token for the
// connection, and tell the connection which gateway to talk to (spec 9.6, 9.7). `hooks` wires the
// stores' dispatcher and the hello pull in (state/stores.ts, state/initial-sync.ts).

export type BootstrapInput = {
  protocol: string;
  host: string;
  pathname: string;
  search: string;
  hash: string;
  /** `import.meta.env.DEV` — the page is served by the Vite dev server. */
  dev: boolean;
};

export type BootstrapPlan = {
  deepLink: DeepLinkPlan;
  gatewayUrl: string;
  /** Set when the address bar carried a new `gatewayUrl` to remember for this tab. */
  gatewayUrlToSave: string | null;
};

export function planBootstrap(
  input: BootstrapInput,
  rememberedOverride: string | null,
): BootstrapPlan {
  const deepLink = parseDeepLink({ hash: input.hash, search: input.search });
  const gatewayUrlToSave = deepLink.gatewayUrl;
  const gatewayUrl = resolveGatewayUrl({
    protocol: input.protocol,
    host: input.host,
    baseDir: resolveLocation(input.pathname, input.search).dir,
    dev: input.dev,
    override: gatewayUrlToSave ?? rememberedOverride,
  });
  return { deepLink, gatewayUrl, gatewayUrlToSave };
}

export function bootstrapApp(input: BootstrapInput, hooks: ConnectionHooks = {}): BootstrapPlan {
  const plan = planBootstrap(input, loadGatewayUrlOverride());
  if (plan.gatewayUrlToSave) {
    saveGatewayUrlOverride(plan.gatewayUrlToSave);
  }
  const current = new URL(
    `${input.protocol}//${input.host}${input.pathname}${input.search}${input.hash}`,
  );
  applyDeepLink(plan.deepLink, {
    saveToken: (token) => saveGatewayToken(plan.gatewayUrl, token),
    replaceUrl: ({ search, hash }) => {
      current.search = search;
      current.hash = hash;
      window.history.replaceState(window.history.state, "", current.toString());
    },
    warnQueryToken: () => {
      console.warn(
        "[kaijibot] The token arrived as ?token=. Pass it in the URL fragment instead (#token=…); query strings can end up in server logs.",
      );
    },
  });
  configureGatewayConnection(plan.gatewayUrl, hooks);
  return plan;
}

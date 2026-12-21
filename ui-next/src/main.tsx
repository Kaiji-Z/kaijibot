import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";
// Applies the stored theme once and follows system light/dark while the page is open.
import "./state/settingsStore.ts";
import { AppPages } from "./app/AppPages.tsx";
import { AppShell } from "./app/AppShell.tsx";
import { bootstrapApp } from "./app/bootstrap.ts";
import { getGatewayConnection } from "./app/gateway-connection.ts";
import { appRouter } from "./app/router.ts";
import { browserNotifierDeps } from "./features/notifications/install.ts";
import { detectCapabilities } from "./gateway/capabilities.ts";
import { useConnectionStore } from "./state/connectionStore.ts";
import { createOnHello, runInitialSync } from "./state/initial-sync.ts";
import { StoresProvider } from "./state/stores-context.tsx";
import { createAppStores } from "./state/stores.ts";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("KaijiBot: the #root element is missing");
}

// One connection, one event flow (spec 9.5): every frame goes through the stores; a hello runs
// the pull of spec 9.7 and then the `session=` deep-link redirect (state/initial-sync.ts).
const stores = createAppStores();
// The `session=` deep link is read from the hash AFTER the pull — a navigation made while the
// pull runs strips it (router ONE_SHOT_HASH_PARAMS), so the boot hash is captured here and
// served to the FIRST hello only; reconnects read the live hash again (review finding).
const bootHash = window.location.hash;
let helloCount = 0;
browserNotifierDeps().install();
const onHello = createOnHello({
  stores,
  navigate: (route, params, options) => {
    appRouter.navigate(route, params, options);
  },
  hash: () => (helloCount++ === 0 ? bootHash : window.location.hash),
});
// The seq gap (spec 9.7): a light reconnect — the socket is fine, so the pull runs again at once.
stores.onGap(() => {
  const connection = getGatewayConnection();
  if (!connection.connected) {
    return;
  }
  const capabilities = detectCapabilities(useConnectionStore.getState().methods);
  void runInitialSync({
    request: (method, params) => connection.request(method, params),
    stores,
    attentionCapable: capabilities.attention,
    coordinationCapable: capabilities.coordination,
  });
});

// Before the first render: take the token out of the address, pick the gateway, start connecting,
// and hand it the event flow above.
const plan = bootstrapApp(
  {
    protocol: window.location.protocol,
    host: window.location.host,
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
    dev: import.meta.env.DEV,
  },
  { emit: (frame) => stores.dispatch(frame), onHello },
);

// An address the app does not know (the Launcher's seed page, a stale bookmark) is the home page;
// the address becomes the app's own directory, because the assets are relative to it (spec 9.6).
if (appRouter.location.unknown) {
  appRouter.navigate("", {}, { replace: true });
}

// The `#attention=<id>` / `#inbox=1` deep link (spec 9.6 step 3): bootstrap only Parsed it —
// without this navigation the redirect never applied and the link just opened the home page
// (review finding). `item` rides in the query; the inbox highlights and scrolls to the card.
if (plan.deepLink.redirect) {
  appRouter.navigate(plan.deepLink.redirect.route, plan.deepLink.redirect.params, {
    replace: true,
  });
}

createRoot(rootElement).render(
  <StrictMode>
    <StoresProvider value={stores}>
      <AppShell>
        <AppPages />
      </AppShell>
    </StoresProvider>
  </StrictMode>,
);

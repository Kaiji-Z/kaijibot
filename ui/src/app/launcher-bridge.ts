// The Android launcher's channel into the page. The launcher injects one object, `KaijiLauncher`,
// into its WebView before the page loads (`android/.../GatewayActivity.kt`); the page finds it
// when it renders the header. Only the launcher has a front screen of its own to go to — a
// browser has none, and there the button that leaves is not shown at all. A launcher built
// before the channel existed injects nothing: there too the button stays away.

export type LauncherBridge = {
  /**
   * Leaves for the launcher's own front screen (where the gateway is: 本地 / 远程). The page
   * closes, and the next time it opens it starts at the app's front — the same as the back key
   * on a tab's front page.
   */
  showHome: () => void;
};

declare global {
  interface Window {
    KaijiLauncher?: Partial<LauncherBridge>;
  }
}

export function launcherBridge(): LauncherBridge | null {
  const candidate = typeof window === "undefined" ? undefined : window.KaijiLauncher;
  const showHome = candidate?.showHome;
  if (typeof showHome !== "function") {
    return null;
  }
  return {
    showHome: () => {
      showHome();
    },
  };
}

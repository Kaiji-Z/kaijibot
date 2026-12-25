// Which word of spec appendix A the connection indicator shows. The words themselves are i18n
// keys (`connection.*` in i18n/locales); this only picks the key from the state.

import type { ConnectionStatus, ShutdownNotice } from "../state/connectionStore.ts";

export type ConnectionLabelKey =
  | "connection.connected"
  | "connection.connecting"
  | "connection.lost"
  | "connection.authFailed"
  | "connection.restarting";

type ConnectionLabelState = { status: ConnectionStatus; shutdown: ShutdownNotice | null };

export function connectionLabelKey(state: ConnectionLabelState): ConnectionLabelKey {
  // A shutdown notice stays on screen until the gateway is back, whatever the socket does
  // meanwhile (spec 9.7: “show that the gateway is restarting, keep retrying with the backoff”).
  if (state.shutdown) {
    return "connection.restarting";
  }
  switch (state.status) {
    case "connected":
      return "connection.connected";
    case "reconnecting":
      return "connection.lost";
    case "auth-failed":
      return "connection.authFailed";
    default:
      return "connection.connecting";
  }
}

/**
 * The word's own name (`connected`, `lost`, `restarting`, …): the page header carries it as
 * `data-connection-word`, which the stylesheet's narrow-bar rules key on — a long word makes
 * the brand and the back button's word give way (styles/index.css, 「What gives way」).
 */
export function connectionWord(state: ConnectionLabelState): string {
  return connectionLabelKey(state).slice("connection.".length);
}

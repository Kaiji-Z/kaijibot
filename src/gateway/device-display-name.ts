import {
  normalizeOptionalLowercaseString,
  normalizeOptionalString,
} from "../shared/string-coerce.js";
import { GATEWAY_CLIENT_IDS } from "./protocol/client-info.js";

const CLIENT_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  [GATEWAY_CLIENT_IDS.WEBCHAT_UI]: "Webchat UI",
  [GATEWAY_CLIENT_IDS.CONTROL_UI]: "Control UI",
  [GATEWAY_CLIENT_IDS.TUI]: "TUI",
  [GATEWAY_CLIENT_IDS.WEBCHAT]: "Webchat",
  [GATEWAY_CLIENT_IDS.CLI]: "CLI",
  [GATEWAY_CLIENT_IDS.GATEWAY_CLIENT]: "Gateway Client",
  [GATEWAY_CLIENT_IDS.MACOS_APP]: "macOS App",
  [GATEWAY_CLIENT_IDS.IOS_APP]: "iOS App",
  [GATEWAY_CLIENT_IDS.ANDROID_APP]: "Android App",
  [GATEWAY_CLIENT_IDS.NODE_HOST]: "Node Host",
};

/**
 * A readable name for a paired device that sent none. The browser Control UI and the CLI never
 * send one, so their records used to show up as a device id in the devices list.
 *
 * A client this project ships is named by its id; anything else by its platform. With nothing to
 * go on the caller keeps what it has.
 */
export function resolveDeviceDisplayName(params: {
  clientId?: unknown;
  platform?: unknown;
}): string | undefined {
  const clientId = normalizeOptionalLowercaseString(
    typeof params.clientId === "string" ? params.clientId : null,
  );
  if (clientId) {
    const label = CLIENT_DISPLAY_LABELS[clientId];
    if (label) {
      return label;
    }
  }
  return normalizeOptionalString(typeof params.platform === "string" ? params.platform : null);
}

import { describe, expect, it } from "vitest";
import { resolveDeviceDisplayName } from "./device-display-name.js";
import { GATEWAY_CLIENT_IDS } from "./protocol/client-info.js";

// A paired device that sent no display name (the browser Control UI and the CLI never do) used to
// show up as a device id. These labels are what the devices list shows instead.
describe("resolveDeviceDisplayName", () => {
  it("names the clients this project ships by their id", () => {
    expect(resolveDeviceDisplayName({ clientId: GATEWAY_CLIENT_IDS.CONTROL_UI })).toBe(
      "Control UI",
    );
    expect(resolveDeviceDisplayName({ clientId: " CLI " })).toBe("CLI");
    expect(resolveDeviceDisplayName({ clientId: GATEWAY_CLIENT_IDS.TUI })).toBe("TUI");
  });

  it("falls back to the platform, and then to nothing", () => {
    expect(resolveDeviceDisplayName({ clientId: "some-other-client", platform: "linux" })).toBe(
      "linux",
    );
    expect(resolveDeviceDisplayName({ clientId: "some-other-client" })).toBeUndefined();
    expect(resolveDeviceDisplayName({})).toBeUndefined();
  });

  it("never hands back a blank, and ignores values of the wrong type", () => {
    expect(resolveDeviceDisplayName({ clientId: "", platform: "   " })).toBeUndefined();
    expect(resolveDeviceDisplayName({ clientId: 42, platform: ["win32"] })).toBeUndefined();
  });
});

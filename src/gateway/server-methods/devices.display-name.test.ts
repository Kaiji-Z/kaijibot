import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DevicePairingPendingRequest, PairedDevice } from "../../infra/device-pairing.js";
import { deviceHandlers } from "./devices.js";
import type { GatewayRequestHandlerOptions } from "./types.js";

const { listDevicePairingMock } = vi.hoisted(() => ({ listDevicePairingMock: vi.fn() }));

vi.mock("../../infra/device-pairing.js", async () => {
  const actual = await vi.importActual<typeof import("../../infra/device-pairing.js")>(
    "../../infra/device-pairing.js",
  );
  return { ...actual, listDevicePairing: listDevicePairingMock };
});

// A device that was paired before it had a name to send (or by a client that never sends one)
// is listed under a readable label instead of showing its device id.
describe("device.pair.list display names", () => {
  beforeEach(() => {
    listDevicePairingMock.mockReset();
  });

  async function callList(): Promise<{
    pending: DevicePairingPendingRequest[];
    paired: Array<PairedDevice & Record<string, unknown>>;
  }> {
    const respond = vi.fn();
    await deviceHandlers["device.pair.list"]({
      params: {},
      respond,
      client: { connect: { scopes: ["operator.pairing"] } },
      context: {
        logGateway: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
      },
    } as unknown as GatewayRequestHandlerOptions);
    expect(respond).toHaveBeenCalledTimes(1);
    const [ok, payload] = respond.mock.calls[0] as [
      boolean,
      {
        pending: DevicePairingPendingRequest[];
        paired: Array<PairedDevice & Record<string, unknown>>;
      },
    ];
    expect(ok).toBe(true);
    return payload;
  }

  const pairedBase = { publicKey: "public-key", createdAtMs: 1, approvedAtMs: 2 };

  it("lists a paired device that never sent a name under its client's label", async () => {
    listDevicePairingMock.mockResolvedValue({
      pending: [],
      paired: [
        { ...pairedBase, deviceId: "dev-control-ui", clientId: "kaijibot-control-ui" },
        {
          ...pairedBase,
          deviceId: "dev-phone",
          clientId: "kaijibot-android",
          displayName: "My phone",
        },
        { ...pairedBase, deviceId: "dev-other", clientId: "some-other-client", platform: "linux" },
        { ...pairedBase, deviceId: "dev-anonymous" },
      ],
    });

    const { paired } = await callList();

    expect(paired.map((device) => device.displayName)).toEqual([
      "Control UI",
      "My phone",
      "linux",
      undefined,
    ]);
  });

  it("gives a pending request that sent no name the same label", async () => {
    listDevicePairingMock.mockResolvedValue({
      pending: [
        {
          requestId: "req-1",
          deviceId: "dev-cli",
          publicKey: "public-key",
          clientId: "cli",
          clientMode: "cli",
          ts: 1,
        },
      ],
      paired: [],
    });

    const { pending } = await callList();

    expect(pending[0]?.displayName).toBe("CLI");
  });
});

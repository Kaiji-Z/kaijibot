import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HealthSummary } from "../../commands/health.js";

const getHealthSnapshotMock = vi.fn();

vi.mock("../../commands/health.js", () => ({
  getHealthSnapshot: (...args: unknown[]) => getHealthSnapshotMock(...args),
}));

// The gateway answers requests before its startup sequence is over; the first turn sent in that
// window waits, and nothing told the client why. The health snapshot now says so.
describe("gateway boot state in the health snapshot", () => {
  const stub = (): HealthSummary => ({
    ok: true,
    ts: 1,
    durationMs: 1,
    channels: {},
    channelOrder: [],
    channelLabels: {},
    heartbeatSeconds: 0,
    defaultAgentId: "main",
    agents: [],
    sessions: { path: "", count: 0, recent: [] },
  });

  beforeEach(() => {
    getHealthSnapshotMock.mockReset().mockResolvedValue(stub());
  });

  async function loadModule() {
    // The boot flag is module state: each test starts from a gateway that has just come up.
    vi.resetModules();
    return await import("./health-state.js");
  }

  it("says the gateway is booting until its startup sequence is done", async () => {
    const healthState = await loadModule();
    const broadcast = vi.fn();
    healthState.setBroadcastHealthUpdate(broadcast);

    await expect(healthState.refreshGatewayHealthSnapshot({ probe: false })).resolves.toMatchObject(
      { booting: true },
    );
    expect(healthState.isGatewayBooting()).toBe(true);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ booting: true }));
  });

  it("flips when the boot is done and tells the clients at once, not at the next tick", async () => {
    const healthState = await loadModule();
    const broadcast = vi.fn();
    healthState.setBroadcastHealthUpdate(broadcast);
    await healthState.refreshGatewayHealthSnapshot({ probe: false });
    broadcast.mockClear();

    await expect(healthState.markGatewayBooted()).resolves.toMatchObject({ booting: false });

    expect(healthState.isGatewayBooting()).toBe(false);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ booting: false }));
    await expect(healthState.getHealthCache()).toMatchObject({ booting: false });
  });

  it("lets a refresh that is already in the air land first, so the last word is 「booted」", async () => {
    const healthState = await loadModule();
    let release: (value: HealthSummary) => void = () => {};
    getHealthSnapshotMock.mockImplementationOnce(
      () =>
        new Promise<HealthSummary>((resolve) => {
          release = resolve;
        }),
    );
    const inFlight = healthState.refreshGatewayHealthSnapshot({ probe: true });

    const booted = healthState.markGatewayBooted();
    release(stub());
    await inFlight;

    await expect(booted).resolves.toMatchObject({ booting: false });
    expect(getHealthSnapshotMock).toHaveBeenCalledTimes(2);
  });
});

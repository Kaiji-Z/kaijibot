import { beforeEach, describe, expect, it, vi } from "vitest";

const scheduleGatewayGracefulStop = vi.fn();

vi.mock("../../infra/gateway-graceful-stop.js", () => ({
  scheduleGatewayGracefulStop: (opts: { delayMs?: number; reason?: string }) =>
    scheduleGatewayGracefulStop(opts),
}));

type InvokeResult = {
  respond: ReturnType<typeof vi.fn>;
  logGateway: { info: ReturnType<typeof vi.fn> };
};

async function invokeGatewayStop(
  params: unknown,
  client?: { connId: string; clientIp: string },
): Promise<InvokeResult> {
  const respond = vi.fn();
  const logGateway = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const { gatewayLifecycleHandlers } = await import("./gateway-lifecycle.js");
  await gatewayLifecycleHandlers["gateway.stop"]({
    params,
    respond,
    client: client
      ? {
          connect: { client: { id: "cli:update" }, device: { id: "dev-1" } },
          ...client,
        }
      : null,
    context: { logGateway },
  } as never);
  return { respond, logGateway };
}

// Windows can only stop a process from outside with a hard kill, so restart and stop ask the
// gateway to drain, close its listener and exit itself. The response has to be on the wire
// before that starts, and a gateway without a run loop must say so instead of staying silent.
describe("gateway.stop", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scheduleGatewayGracefulStop.mockReturnValue({
      ok: true,
      pid: 4242,
      delayMs: 0,
      reason: "update",
      coalesced: false,
    });
  });

  it("schedules the drain-and-exit and answers first", async () => {
    const { respond, logGateway } = await invokeGatewayStop(
      { note: "update", delayMs: 250 },
      { connId: "conn-1", clientIp: "127.0.0.1" },
    );

    expect(scheduleGatewayGracefulStop).toHaveBeenCalledExactlyOnceWith({
      delayMs: 250,
      reason: "update",
    });
    expect(respond).toHaveBeenCalledExactlyOnceWith(
      true,
      {
        ok: true,
        scheduled: { ok: true, pid: 4242, delayMs: 0, reason: "update", coalesced: false },
      },
      undefined,
    );
    expect(logGateway.info).toHaveBeenCalledWith(
      "gateway.stop scheduled actor=cli:update device=dev-1 ip=127.0.0.1 conn=conn-1 delayMs=0 reason=update",
    );
  });

  it("reports a gateway without a run loop as unavailable instead of pretending", async () => {
    scheduleGatewayGracefulStop.mockReturnValue({ ok: false, reason: "unsupported" });

    const { respond } = await invokeGatewayStop({});

    expect(respond).toHaveBeenCalledExactlyOnceWith(
      false,
      undefined,
      expect.objectContaining({ code: "UNAVAILABLE" }),
    );
  });

  it("rejects params the schema does not allow", async () => {
    const { respond } = await invokeGatewayStop({ delayMs: -1 });

    expect(scheduleGatewayGracefulStop).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledExactlyOnceWith(
      false,
      undefined,
      expect.objectContaining({ code: "INVALID_REQUEST" }),
    );
  });
});

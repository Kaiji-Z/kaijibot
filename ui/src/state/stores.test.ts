import { describe, expect, it } from "vitest";
import { CONNECTION_GAP_EVENT } from "../app/gateway-connection.ts";
import { gatewayEventBus } from "../gateway/event-bus.ts";
import type { GatewayFrame } from "../gateway/frames.ts";
import type { GatewayEventFrame } from "../gateway/gateway.ts";
import { createAppStores } from "./stores.ts";

const frame = (event: string, payload: Record<string, unknown>): GatewayFrame => ({
  type: "event",
  event,
  payload,
});

describe("createAppStores", () => {
  it("dispatch runs one frame through the bus, the bots store and the activity buffer", () => {
    const stores = createAppStores();
    const seen: GatewayEventFrame[] = [];
    const off = gatewayEventBus.on("agent", (_payload, delivered) => {
      seen.push(delivered);
    });
    stores.dispatch(
      frame("agent", {
        runId: "r1",
        sessionKey: "agent:main:main",
        stream: "lifecycle",
        data: { phase: "start" },
      }),
    );
    off();
    expect(seen).toHaveLength(1);
    // The store actions live behind getState() — this is the regression for calling them
    // as properties of the zustand bound store (which only carries getState/setState).
    expect(stores.bots.getState().runs["r1"]?.state).toBe("running");
    expect(stores.activity.items()).toHaveLength(1);
  });

  it("noise frames reach nothing but the bus; onGap fires its own handlers once per gap", () => {
    const stores = createAppStores();
    stores.dispatch(frame("tick", {}));
    expect(stores.bots.getState().runs).toEqual({});
    expect(stores.activity.items()).toHaveLength(0);
    let fired = 0;
    const off = stores.onGap(() => {
      fired += 1;
    });
    gatewayEventBus.emit(frame(CONNECTION_GAP_EVENT, {}));
    off();
    expect(fired).toBe(1);
  });
});

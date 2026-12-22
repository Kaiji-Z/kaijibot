import { describe, expect, it } from "vitest";
import { connectionLabelKey } from "./connection-label.ts";

describe("connectionLabelKey", () => {
  it("names every status with its i18n key", () => {
    const cases = [
      [{ status: "idle", shutdown: null }, "connection.connecting"],
      [{ status: "connecting", shutdown: null }, "connection.connecting"],
      [{ status: "connected", shutdown: null }, "connection.connected"],
      [{ status: "reconnecting", shutdown: null }, "connection.lost"],
      [{ status: "auth-failed", shutdown: null }, "connection.authFailed"],
    ] as const;
    for (const [state, key] of cases) {
      expect(connectionLabelKey(state)).toBe(key);
    }
  });

  it("a shutdown notice wins over the socket status until the gateway is back", () => {
    const notice = { reason: "update", restartExpectedMs: 5000 };
    expect(connectionLabelKey({ status: "connected", shutdown: notice })).toBe(
      "connection.restarting",
    );
    expect(connectionLabelKey({ status: "reconnecting", shutdown: notice })).toBe(
      "connection.restarting",
    );
  });
});

import { asObject } from "../gateway/frames.ts";
import type { GatewayRequest } from "./attention.ts";

// Pairing decisions (spec §5.5 action table): `{requestId}` per
// `src/gateway/protocol/schema/devices.ts` and `nodes.ts`, plus the paired-device list of
// §5.9.1 (`device.pair.list` → `{pending, paired}`) and `device.pair.remove {deviceId}`.

export async function approveDevicePair(request: GatewayRequest, requestId: string): Promise<void> {
  await request("device.pair.approve", { requestId });
}

export async function rejectDevicePair(request: GatewayRequest, requestId: string): Promise<void> {
  await request("device.pair.reject", { requestId });
}

export async function approveNodePair(request: GatewayRequest, requestId: string): Promise<void> {
  await request("node.pair.approve", { requestId });
}

export async function rejectNodePair(request: GatewayRequest, requestId: string): Promise<void> {
  await request("node.pair.reject", { requestId });
}

/** The paired device as `device.pair.list` returns it (already redacted gateway-side). */
export type PairedDeviceView = {
  deviceId: string;
  displayName?: string;
  platform?: string;
  deviceFamily?: string;
  clientId?: string;
  clientMode?: string;
  role?: string;
  approvedAtMs?: number;
  createdAtMs?: number;
};

function mapPairedDevice(raw: unknown): PairedDeviceView | null {
  const device = asObject(raw);
  if (!device || typeof device.deviceId !== "string") {
    return null;
  }
  const optional = (key: string): string | undefined =>
    typeof device[key] === "string" ? (device[key] as string) : undefined;
  const ms = (key: string): number | undefined =>
    typeof device[key] === "number" ? (device[key] as number) : undefined;
  return {
    deviceId: device.deviceId,
    ...(optional("displayName") ? { displayName: optional("displayName") } : {}),
    ...(optional("platform") ? { platform: optional("platform") } : {}),
    ...(optional("deviceFamily") ? { deviceFamily: optional("deviceFamily") } : {}),
    ...(optional("clientId") ? { clientId: optional("clientId") } : {}),
    ...(optional("clientMode") ? { clientMode: optional("clientMode") } : {}),
    ...(optional("role") ? { role: optional("role") } : {}),
    ...(ms("approvedAtMs") !== undefined ? { approvedAtMs: ms("approvedAtMs") } : {}),
    ...(ms("createdAtMs") !== undefined ? { createdAtMs: ms("createdAtMs") } : {}),
  };
}

export type DevicePairsView = {
  paired: PairedDeviceView[];
};

export async function fetchDevicePairs(request: GatewayRequest): Promise<DevicePairsView> {
  const payload = asObject(await request("device.pair.list", {}));
  const pairedRaw = Array.isArray(payload?.paired) ? payload.paired : [];
  return {
    paired: pairedRaw
      .map((device) => mapPairedDevice(device))
      .filter((device): device is PairedDeviceView => device !== null),
  };
}

export async function removeDevicePair(request: GatewayRequest, deviceId: string): Promise<void> {
  await request("device.pair.remove", { deviceId });
}

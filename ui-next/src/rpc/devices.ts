import type { GatewayRequest } from "./attention.ts";

// Pairing decisions (spec §5.5 action table): `{requestId}` per
// `src/gateway/protocol/schema/devices.ts` and `nodes.ts`.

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

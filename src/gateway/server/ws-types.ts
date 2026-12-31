import type { WebSocket } from "ws";
import type { ConnectParams } from "../protocol/index.js";
import type { UiUser } from "../ui-users.js";

export type GatewayWsClient = {
  socket: WebSocket;
  connect: ConnectParams;
  /** The Control UI user the handshake resolved this connection to (U2); absent with the switch off. */
  user?: UiUser;
  connId: string;
  usesSharedGatewayAuth: boolean;
  sharedGatewaySessionGeneration?: string;
  presenceKey?: string;
  clientIp?: string;
  canvasHostUrl?: string;
  canvasCapability?: string;
  canvasCapabilityExpiresAtMs?: number;
};

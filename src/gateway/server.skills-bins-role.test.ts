import { describe, expect, test } from "vitest";
import type { WebSocket } from "ws";
import { GATEWAY_CLIENT_MODES, GATEWAY_CLIENT_NAMES } from "../utils/message-channel.js";
import { issueOperatorToken, openTrackedWs } from "./device-authz.test-helpers.js";
import {
  connectOk,
  installGatewayTestHooks,
  rpcReq,
  startServerWithClient,
} from "./test-helpers.js";

installGatewayTestHooks({ scope: "suite" });

// skills.bins was a node-role method: the console, which connects as an operator, could only get
// 「unauthorized role: operator」 for a read-only list. The node side is covered where the node role
// is enforced (server.roles-allowlist-update.test.ts).
describe("skills.bins from the operator role", () => {
  test("an operator holding operator.read gets the skill bin list", async () => {
    const started = await startServerWithClient("secret");
    const reader = await issueOperatorToken({
      name: "skills-bins-reader",
      approvedScopes: ["operator.read"],
      tokenScopes: ["operator.read"],
      clientId: GATEWAY_CLIENT_NAMES.TEST,
      clientMode: GATEWAY_CLIENT_MODES.TEST,
    });

    let ws: WebSocket | undefined;
    try {
      ws = await openTrackedWs(started.port);
      await connectOk(ws, {
        skipDefaultAuth: true,
        deviceToken: reader.token,
        deviceIdentityPath: reader.identityPath,
        scopes: ["operator.read"],
      });

      const res = await rpcReq(ws, "skills.bins", {});
      expect(res.ok).toBe(true);
      const bins = (res.payload as { bins?: unknown } | undefined)?.bins;
      expect(Array.isArray(bins)).toBe(true);

      // The read scope is not a blanket: an admin method still refuses this caller.
      const refused = await rpcReq(ws, "set-heartbeats", { enabled: false });
      expect(refused.ok).toBe(false);
      expect(refused.error?.message ?? "").toContain("missing scope");
    } finally {
      ws?.close();
      started.ws.close();
      await started.server.close();
      started.envSnapshot.restore();
    }
  });
});

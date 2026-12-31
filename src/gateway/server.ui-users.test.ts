import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { WebSocket } from "ws";
import { resolveCognitiveUserId } from "../cognitive/identity.js";
import {
  connectOk,
  connectReq,
  installGatewayTestHooks,
  rpcReq,
  testState,
  trackConnectChallengeNonce,
  withGatewayServer,
} from "./test-helpers.js";

// U2 (.goal/SPEC-needs-you-activity.md §3): the handshake carries the Control UI user. `connect`
// gains `user?: { id }`; `hello-ok` echoes the effective user — the named one when the registry
// knows it, the legacy operator when nobody is named. A name the registry does not know refuses
// the connect (a stale choice in the UI must not write into someone else's profile). With
// `gateway.controlUi.multiUser` off the field is ignored and hello-ok carries no user, exactly
// as before the switch existed. `sessions.create` on a named user's connection gives the new
// session the user's :sender: segment, so the cognitive layer reads the user from the key.

installGatewayTestHooks({ scope: "suite" });

async function seedRegistry(users: unknown[]): Promise<void> {
  const stateDir = process.env.KAIJIBOT_STATE_DIR;
  if (!stateDir) {
    throw new Error("expected KAIJIBOT_STATE_DIR from the gateway test hooks");
  }
  await mkdir(stateDir, { recursive: true });
  await writeFile(path.join(stateDir, "users.json"), JSON.stringify({ version: 1, users }), "utf8");
}

async function openSocket(port: number): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  trackConnectChallengeNonce(ws);
  await new Promise<void>((resolve) => ws.once("open", resolve));
  return ws;
}

const REGISTRY = [
  { id: "operator", name: "Operator", legacy: true },
  { id: "kaiji", name: "Kaiji" },
];

describe("handshake user (multi-user on)", () => {
  test("hello-ok echoes the named user, or the legacy operator when nobody is named", async () => {
    await seedRegistry(REGISTRY);
    await withGatewayServer(async ({ port }) => {
      const named = await openSocket(port);
      const helloNamed = (await connectOk(named, { user: { id: "kaiji" } })) as {
        user?: unknown;
      };
      expect(helloNamed.user).toEqual({ id: "kaiji", name: "Kaiji" });
      named.close();

      const unnamed = await openSocket(port);
      const helloUnnamed = (await connectOk(unnamed)) as { user?: unknown };
      expect(helloUnnamed.user).toEqual({ id: "operator", name: "Operator", legacy: true });
      unnamed.close();

      const operator = await openSocket(port);
      const helloOperator = (await connectOk(operator, { user: { id: "operator" } })) as {
        user?: unknown;
      };
      expect(helloOperator.user).toEqual({ id: "operator", name: "Operator", legacy: true });
      operator.close();
    });
  });

  test("a name the registry does not know refuses the connect", async () => {
    await seedRegistry(REGISTRY);
    await withGatewayServer(async ({ port }) => {
      const ws = await openSocket(port);
      try {
        const res = await connectReq(ws, { user: { id: "nobody" } });
        expect(res.ok).toBe(false);
        expect(res.error?.message ?? "").toContain("nobody");
      } finally {
        ws.close();
      }
    });
  });

  test("a renamed legacy operator is echoed with the name it was given", async () => {
    await seedRegistry([{ id: "operator", name: "我", legacy: true }]);
    await withGatewayServer(async ({ port }) => {
      const ws = await openSocket(port);
      try {
        const hello = (await connectOk(ws)) as { user?: unknown };
        expect(hello.user).toEqual({ id: "operator", name: "我", legacy: true });
      } finally {
        ws.close();
      }
    });
  });
});

describe("handshake user (multi-user off)", () => {
  test("the field is ignored and hello-ok carries no user", async () => {
    await seedRegistry(REGISTRY);
    testState.gatewayControlUi = { multiUser: false };
    await withGatewayServer(async ({ port }) => {
      const named = await openSocket(port);
      const helloNamed = (await connectOk(named, { user: { id: "kaiji" } })) as {
        user?: unknown;
      };
      expect(helloNamed.user).toBeUndefined();
      named.close();

      // A name the registry does not know is not an error either: with the switch off nothing
      // reads the field.
      const unknown = await openSocket(port);
      const helloUnknown = (await connectOk(unknown, { user: { id: "nobody" } })) as {
        user?: unknown;
      };
      expect(helloUnknown.user).toBeUndefined();
      unknown.close();
    });
  });
});

describe("sessions.create on a named user's connection", () => {
  test("the new session carries the user in a :sender: segment; the legacy operator's is unchanged", async () => {
    await seedRegistry(REGISTRY);
    await withGatewayServer(async ({ port }) => {
      const named = await openSocket(port);
      try {
        await connectOk(named, { user: { id: "kaiji" } });
        const created = await rpcReq<{ key?: string }>(named, "sessions.create", {
          agentId: "main",
        });
        expect(created.ok).toBe(true);
        const key = String(created.payload?.key ?? "");
        expect(key).toMatch(/^agent:main:dashboard:[0-9a-f-]+:sender:kaiji$/);
        expect(resolveCognitiveUserId(key)).toBe("kaiji");
      } finally {
        named.close();
      }

      const legacy = await openSocket(port);
      try {
        await connectOk(legacy);
        const created = await rpcReq<{ key?: string }>(legacy, "sessions.create", {
          agentId: "main",
        });
        expect(created.ok).toBe(true);
        expect(String(created.payload?.key ?? "")).toMatch(/^agent:main:dashboard:[0-9a-f-]+$/);
      } finally {
        legacy.close();
      }
    });
  });
});

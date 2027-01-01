import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { AcpRuntime, AcpRuntimeEnsureInput, AcpRuntimeHandle } from "../runtime/types.js";

const hoisted = vi.hoisted(() => ({
  listAcpSessionEntriesMock: vi.fn(),
  readAcpSessionEntryMock: vi.fn(),
  upsertAcpSessionMetaMock: vi.fn(),
  requireAcpRuntimeBackendMock: vi.fn(),
}));

vi.mock("../runtime/session-meta.js", () => ({
  listAcpSessionEntries: (params: unknown) => hoisted.listAcpSessionEntriesMock(params),
  readAcpSessionEntry: (params: unknown) => hoisted.readAcpSessionEntryMock(params),
  upsertAcpSessionMeta: (params: unknown) => hoisted.upsertAcpSessionMetaMock(params),
}));

vi.mock("../runtime/registry.js", async () => {
  const actual =
    await vi.importActual<typeof import("../runtime/registry.js")>("../runtime/registry.js");
  return {
    ...actual,
    getAcpRuntimeBackend: (backendId?: string) => {
      try {
        return hoisted.requireAcpRuntimeBackendMock(backendId);
      } catch {
        return null;
      }
    },
    requireAcpRuntimeBackend: (backendId?: string) =>
      hoisted.requireAcpRuntimeBackendMock(backendId),
  };
});

import { AcpSessionManager, __testing } from "./manager.js";

const cfg = {
  acp: { enabled: true, backend: "antigravity", dispatch: { enabled: true } },
} as const;

const launch = {
  systemPromptAppend: "You are Kaiji.",
  mcpServers: [
    { name: "kaiji", url: "https://example.test/mcp", headers: [{ name: "x", value: "1" }] },
  ],
  env: { KAIJIBOT_ACP_SLOT: "1" },
};

describe("AcpSessionManager launch input (A3a)", () => {
  let ensureSession: Mock<(input: AcpRuntimeEnsureInput) => Promise<AcpRuntimeHandle>>;

  beforeEach(() => {
    __testing.resetAcpSessionManagerForTests();
    hoisted.listAcpSessionEntriesMock.mockReset().mockResolvedValue([]);
    hoisted.readAcpSessionEntryMock.mockReset();
    hoisted.upsertAcpSessionMetaMock
      .mockReset()
      .mockImplementation(async (params: { sessionKey: string }) => ({
        sessionKey: params.sessionKey,
        storeSessionKey: params.sessionKey,
        acp: {
          backend: "antigravity",
          agent: "main",
          runtimeSessionName: "runtime-1",
          mode: "persistent" as const,
          state: "idle" as const,
          lastActivityAt: Date.now(),
        },
      }));
    ensureSession = vi.fn(
      async (input: AcpRuntimeEnsureInput): Promise<AcpRuntimeHandle> => ({
        sessionKey: input.sessionKey,
        backend: "antigravity",
        runtimeSessionName: `${input.sessionKey}:runtime`,
      }),
    );
    const runtime: AcpRuntime = {
      ensureSession,
      runTurn: async function* () {
        yield { type: "done" as const, stopReason: "end_turn" };
      },
      cancel: async () => {},
      close: async () => {},
    };
    hoisted.requireAcpRuntimeBackendMock
      .mockReset()
      .mockReturnValue({ id: "antigravity", runtime });
  });

  it("carries the bot's identity, the MCP servers and the extra environment to the backend when a session starts", async () => {
    const manager = new AcpSessionManager();
    await manager.initializeSession({
      cfg,
      sessionKey: "agent:main:acp:s1",
      agent: "main",
      mode: "persistent",
      ...launch,
    });
    expect(ensureSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionKey: "agent:main:acp:s1",
        systemPromptAppend: "You are Kaiji.",
        mcpServers: launch.mcpServers,
        env: { KAIJIBOT_ACP_SLOT: "1" },
      }),
    );
  });

  it("passes nothing of the kind when the caller gave none, so a backend's own defaults stand", async () => {
    const manager = new AcpSessionManager();
    await manager.initializeSession({
      cfg,
      sessionKey: "agent:main:acp:s2",
      agent: "main",
      mode: "persistent",
    });
    const input = ensureSession.mock.calls[0]?.[0] as AcpRuntimeEnsureInput;
    expect(input.systemPromptAppend).toBeUndefined();
    expect(input.mcpServers).toBeUndefined();
  });
});

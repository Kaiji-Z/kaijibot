import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __testing as registryTesting,
  registerAcpRuntimeBackend,
} from "../../acp/runtime/registry.js";
import type { AcpRuntime, AcpRuntimeSignInStep } from "../../acp/runtime/types.js";
import type { KaijiBotConfig } from "../../config/config.js";
import { handleAcpCommand } from "./commands-acp.js";
import { buildCommandTestParams } from "./commands-spawn.test-harness.js";

const cfg = { acp: { enabled: true, dispatch: { enabled: true } } } as unknown as KaijiBotConfig;
const link = "https://accounts.google.com/o/oauth2/auth?state=xyz";

function backendWithSignIn(signIn: AcpRuntime["signIn"]): AcpRuntime {
  return {
    ensureSession: vi.fn(),
    runTurn: vi.fn(async function* () {}),
    cancel: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    signIn,
  };
}

async function run(commandBody: string) {
  const params = buildCommandTestParams(commandBody, cfg, {
    Provider: "discord",
    Surface: "discord",
  });
  return handleAcpCommand(params, true);
}

describe("/acp login", () => {
  beforeEach(() => {
    registryTesting.resetAcpRuntimeBackendsForTests();
  });
  afterEach(() => {
    registryTesting.resetAcpRuntimeBackendsForTests();
  });

  it("starts the backend's own sign-in and hands out its link; the code goes back the same way", async () => {
    const signIn = vi.fn<(input: { code?: string }) => Promise<AcpRuntimeSignInStep>>(
      async (input): Promise<AcpRuntimeSignInStep> =>
        input?.code
          ? { kind: "done", message: "Signed in as someone@example.com (Google OAuth)." }
          : {
              kind: "url",
              url: link,
              message:
                "Open this link to sign in with Google, then send the code back as `/acp login <code>`.",
            },
    );
    registerAcpRuntimeBackend({ id: "antigravity", runtime: backendWithSignIn(signIn) });

    const started = await run("/acp login");
    expect(started?.shouldContinue).toBe(false);
    expect(started?.reply?.text).toContain(link);
    expect(started?.reply?.text).toContain("/acp login");

    const finished = await run("/acp login 4/0GOOD");
    expect(signIn).toHaveBeenLastCalledWith({ code: "4/0GOOD" });
    expect(finished?.reply?.text).toContain("Signed in as someone@example.com");
  });

  it("passes a failure through in agy's own words", async () => {
    registerAcpRuntimeBackend({
      id: "antigravity",
      runtime: backendWithSignIn(async () => ({
        kind: "failed",
        message: "Error: invalid authorization code",
      })),
    });
    const result = await run("/acp login nope");
    expect(result?.reply?.text).toContain("invalid authorization code");
  });

  it("says when the backend has no sign-in of its own, and when there is no backend", async () => {
    registerAcpRuntimeBackend({
      id: "plain",
      runtime: {
        ensureSession: vi.fn(),
        runTurn: vi.fn(async function* () {}),
        cancel: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
      },
    });
    const plain = await run("/acp login");
    expect(plain?.reply?.text).toMatch(/no sign-in of its own/i);

    registryTesting.resetAcpRuntimeBackendsForTests();
    const none = await run("/acp login");
    expect(none?.reply?.text).toContain("ACP_BACKEND_MISSING");
  });

  it("is listed in the help", async () => {
    const help = await run("/acp help");
    expect(help?.reply?.text).toContain("/acp login [authorization code]");
  });
});

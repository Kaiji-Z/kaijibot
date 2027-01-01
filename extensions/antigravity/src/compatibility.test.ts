import type { AcpInitializeResult } from "kaijibot/plugin-sdk/acp-runtime";
import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_ACP_MINIMUM_VERSION,
  ANTIGRAVITY_ACP_SERVER_NAME,
  checkAntigravityCompatibility,
} from "./compatibility.ts";

/** What the local agy 1.6.7 answered on 2027-01-01 (live probe), reduced to what the gate reads. */
const antigravity = (patch: Partial<AcpInitializeResult> = {}): AcpInitializeResult => ({
  protocolVersion: 1,
  agentInfo: { name: "Antigravity ACP Server", version: "1.6.7" },
  authMethods: [{ id: "oauth-personal", name: "OAuth" }],
  capabilities: {
    loadSession: true,
    sessionCapabilities: { resume: {}, list: {} },
    _meta: { antigravity: { systemPrompt: { append: true } } },
  },
  meta: undefined,
  ...patch,
});

const without = (capabilities: Record<string, unknown>, ...path: string[]) => {
  const clone = structuredClone(capabilities) as Record<string, unknown>;
  let cursor = clone;
  for (const key of path.slice(0, -1)) {
    cursor = cursor[key] as Record<string, unknown>;
  }
  delete cursor[path[path.length - 1] as string];
  return clone;
};

describe("checkAntigravityCompatibility", () => {
  it("accepts the server the local agy 1.6.7 presents as", () => {
    expect(checkAntigravityCompatibility(antigravity())).toEqual({ ok: true, version: "1.6.7" });
    expect(ANTIGRAVITY_ACP_SERVER_NAME).toBe("Antigravity ACP Server");
    expect(ANTIGRAVITY_ACP_MINIMUM_VERSION).toBe("1.5.5");
  });

  it("takes the system-prompt capability from the answer's top-level _meta too", () => {
    const capabilities = without(antigravity().capabilities, "_meta");
    const result = checkAntigravityCompatibility(
      antigravity({ capabilities, meta: { antigravity: { systemPrompt: { append: true } } } }),
    );
    expect(result).toEqual({ ok: true, version: "1.6.7" });
  });

  it("refuses an agent that is not Antigravity's ACP server, naming what it met", () => {
    const result = checkAntigravityCompatibility(
      antigravity({ agentInfo: { name: "fake-acp-agent", version: "1.6.7" } }),
    );
    expect(result).toMatchObject({ ok: false, code: "AGENT_NAME" });
    expect(result.ok ? "" : result.reason).toMatch(/fake-acp-agent/);
  });

  it("refuses a version below the minimum, a missing version, and one that is not a version", () => {
    for (const version of ["1.5.4", "", "not-a-version"]) {
      expect(
        checkAntigravityCompatibility(
          antigravity({ agentInfo: { name: "Antigravity ACP Server", version } }),
        ),
      ).toMatchObject({ ok: false, code: "AGENT_VERSION" });
    }
    // An agent that names itself not at all is refused as unnamed, before any version is read.
    expect(checkAntigravityCompatibility(antigravity({ agentInfo: undefined }))).toMatchObject({
      ok: false,
      code: "AGENT_NAME",
    });
  });

  it("refuses another protocol version", () => {
    expect(checkAntigravityCompatibility(antigravity({ protocolVersion: 2 }))).toMatchObject({
      ok: false,
      code: "PROTOCOL_VERSION",
    });
  });

  it("refuses an agent that cannot load, resume or list sessions", () => {
    expect(
      checkAntigravityCompatibility(
        antigravity({ capabilities: without(antigravity().capabilities, "loadSession") }),
      ),
    ).toMatchObject({ ok: false, code: "LOAD_SESSION" });
    expect(
      checkAntigravityCompatibility(
        antigravity({
          capabilities: without(antigravity().capabilities, "sessionCapabilities", "resume"),
        }),
      ),
    ).toMatchObject({ ok: false, code: "RESUME" });
    expect(
      checkAntigravityCompatibility(
        antigravity({
          capabilities: without(antigravity().capabilities, "sessionCapabilities", "list"),
        }),
      ),
    ).toMatchObject({ ok: false, code: "LIST" });
  });

  it("refuses an agent that cannot take a system prompt: the bot's identity rides on it", () => {
    expect(
      checkAntigravityCompatibility(
        antigravity({ capabilities: without(antigravity().capabilities, "_meta") }),
      ),
    ).toMatchObject({ ok: false, code: "SYSTEM_PROMPT_APPEND" });
    const falseFlag = antigravity();
    falseFlag.capabilities = {
      ...falseFlag.capabilities,
      _meta: { antigravity: { systemPrompt: { append: false } } },
    };
    expect(checkAntigravityCompatibility(falseFlag)).toMatchObject({
      ok: false,
      code: "SYSTEM_PROMPT_APPEND",
    });
  });
});

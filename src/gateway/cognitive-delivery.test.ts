import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { findSessionKeyForUserId, resolveCognitiveDeliveryTarget } from "./cognitive-delivery.js";

describe("findSessionKeyForUserId", () => {
  let tempDir: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "cognitive-delivery-test-"));
    originalHome = process.env.KAIJIBOT_HOME;
    process.env.KAIJIBOT_HOME = tempDir;
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (originalHome !== undefined) {
      process.env.KAIJIBOT_HOME = originalHome;
    } else {
      delete process.env.KAIJIBOT_HOME;
    }
  });

  function writeSessionStore(entries: Record<string, unknown>): string {
    const sessionsDir = join(tempDir, "sessions", "main");
    mkdirSync(sessionsDir, { recursive: true });
    const storePath = join(sessionsDir, "sessions.json");
    writeFileSync(storePath, JSON.stringify(entries), "utf-8");
    return storePath;
  }

  function makeCfg(storePath: string) {
    return { session: { store: storePath } } as never;
  }

  it("returns direct key when agent:main:{userId} entry exists", () => {
    const storePath = writeSessionStore({
      "agent:main:kaijibot-tui": { lastChannel: "tui" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "kaijibot-tui");
    expect(result).toBe("agent:main:kaijibot-tui");
  });

  it("returns channel-routed key for Feishu session", () => {
    const storePath = writeSessionStore({
      "agent:main:feishu:direct:ou_abc123": { lastChannel: "feishu", lastTo: "ou_abc123" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "ou_abc123");
    expect(result).toBe("agent:main:feishu:direct:ou_abc123");
  });

  it("prefers direct match over channel-routed match", () => {
    const storePath = writeSessionStore({
      "agent:main:simple-user": { lastChannel: "cli" },
      "agent:main:feishu:direct:simple-user": { lastChannel: "feishu" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "simple-user");
    expect(result).toBe("agent:main:simple-user");
  });

  it("finds the user's topic session when no key ends with the user id", () => {
    const topicKey = "agent:main:feishu:direct:ou_abc123:topic:omt_topic1";
    const storePath = writeSessionStore({
      [topicKey]: { lastChannel: "feishu", lastTo: "omt_topic1" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "ou_abc123");
    expect(result).toBe(topicKey);
  });

  it("does not match the topic session of another user", () => {
    const storePath = writeSessionStore({
      "agent:main:feishu:direct:ou_other:topic:omt_topic1": { lastChannel: "feishu" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "ou_abc123");
    expect(result).toBeUndefined();
  });

  it("prefers a key that ends with the user id over the user's topic session", () => {
    const storePath = writeSessionStore({
      "agent:main:feishu:direct:ou_abc123:topic:omt_topic1": { lastChannel: "feishu" },
      "agent:main:feishu:direct:ou_abc123": { lastChannel: "feishu" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "ou_abc123");
    expect(result).toBe("agent:main:feishu:direct:ou_abc123");
  });

  it("returns undefined when no matching session exists", () => {
    const storePath = writeSessionStore({
      "agent:main:feishu:direct:ou_other": { lastChannel: "feishu" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "ou_nonexistent");
    expect(result).toBeUndefined();
  });

  it("returns undefined when session store file does not exist", () => {
    const cfg = makeCfg(join(tempDir, "sessions", "{agentId}", "sessions.json"));
    const result = findSessionKeyForUserId(cfg, "any-user");
    expect(result).toBeUndefined();
  });

  it("skips subagent session keys", () => {
    const storePath = writeSessionStore({
      "agent:main:subagent:ou_abc123": { lastChannel: "feishu" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "ou_abc123");
    expect(result).toBeUndefined();
  });

  it("skips cron session keys", () => {
    const storePath = writeSessionStore({
      "agent:main:cron:ou_abc123": { lastChannel: "feishu" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "ou_abc123");
    expect(result).toBeUndefined();
  });

  it("returns undefined when cfg is undefined", () => {
    const result = findSessionKeyForUserId(undefined, "any-user");
    expect(result).toBeUndefined();
  });

  it("uses agentId parameter to search the correct agent store", () => {
    const storeTemplate = join(tempDir, "sessions", "{agentId}", "sessions.json");
    for (const agentId of ["main", "xiantiaojun-bot"]) {
      const dir = join(tempDir, "sessions", agentId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "sessions.json"),
        JSON.stringify({
          [`agent:${agentId}:ou_test`]: { lastChannel: "feishu", lastTo: "ou_test" },
        }),
        "utf-8",
      );
    }
    const cfg = { session: { store: storeTemplate } } as never;

    const xjResult = findSessionKeyForUserId(cfg, "ou_test", "xiantiaojun-bot");
    expect(xjResult).toBe("agent:xiantiaojun-bot:ou_test");

    const mainResult = findSessionKeyForUserId(cfg, "ou_test");
    expect(mainResult).toBe("agent:main:ou_test");
  });

  // U5 (.goal/SPEC-needs-you-activity.md §3): a named Control UI user's main conversation is
  // `agent:<bot>:ui:<id>` (U2/U3). It ends with the user id, so the generic suffix loop finds
  // it; it must also win over a dashboard session the same user opened (whose key sorts before
  // `ui:` and ends with the same `:sender:<id>`), and over an operator main key for an id that
  // happens to be "main".
  it("finds a named Control UI user's main session key (agent:<bot>:ui:<id>)", () => {
    const storePath = writeSessionStore({
      "agent:main:ui:kaiji": { lastChannel: "webchat" },
    });
    expect(findSessionKeyForUserId(makeCfg(storePath), "kaiji")).toBe("agent:main:ui:kaiji");
  });

  it("prefers the named user's main ui session over a dashboard session of the same user", () => {
    const storePath = writeSessionStore({
      "agent:main:dashboard:abc:sender:kaiji": { lastChannel: "webchat" },
      "agent:main:ui:kaiji": { lastChannel: "webchat" },
    });
    expect(findSessionKeyForUserId(makeCfg(storePath), "kaiji")).toBe("agent:main:ui:kaiji");
  });

  it("keeps the named user's dashboard session when that is the only one", () => {
    const storePath = writeSessionStore({
      "agent:main:dashboard:abc:sender:kaiji": { lastChannel: "webchat" },
    });
    expect(findSessionKeyForUserId(makeCfg(storePath), "kaiji")).toBe(
      "agent:main:dashboard:abc:sender:kaiji",
    );
  });

  it("prefers the ui main session for an id that also ends an operator main key", () => {
    const storePath = writeSessionStore({
      "agent:main:main": { lastChannel: "webchat" },
      "agent:main:ui:main": { lastChannel: "webchat" },
    });
    expect(findSessionKeyForUserId(makeCfg(storePath), "main")).toBe("agent:main:ui:main");
  });

  it("falls back to main session for operator userId", () => {
    const storePath = writeSessionStore({
      "agent:main:main": { lastChannel: "webchat", lastTo: "operator" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "operator");
    expect(result).toBe("agent:main:main");
  });

  it("operator fallback skips subagent and cron main sessions", () => {
    const storePath = writeSessionStore({
      "agent:main:subagent:main": { lastChannel: "feishu" },
      "agent:main:cron:main": { lastChannel: "feishu" },
      "agent:main:main": { lastChannel: "webchat", lastTo: "operator" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "operator");
    expect(result).toBe("agent:main:main");
  });

  it("operator fallback returns undefined when no main session exists", () => {
    const storePath = writeSessionStore({
      "agent:main:feishu:direct:ou_abc": { lastChannel: "feishu" },
    });
    const result = findSessionKeyForUserId(makeCfg(storePath), "operator");
    expect(result).toBeUndefined();
  });
});

describe("resolveCognitiveDeliveryTarget", () => {
  let tempDir: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "cognitive-delivery-test-"));
    originalHome = process.env.KAIJIBOT_HOME;
    process.env.KAIJIBOT_HOME = tempDir;
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (originalHome !== undefined) {
      process.env.KAIJIBOT_HOME = originalHome;
    } else {
      delete process.env.KAIJIBOT_HOME;
    }
  });

  function writeSessionStore(entries: Record<string, unknown>): string {
    const sessionsDir = join(tempDir, "sessions", "main");
    mkdirSync(sessionsDir, { recursive: true });
    const storePath = join(sessionsDir, "sessions.json");
    writeFileSync(storePath, JSON.stringify(entries), "utf-8");
    return storePath;
  }

  function makeCfg(storePath: string) {
    return { session: { store: storePath } } as never;
  }

  it("returns delivery target when session has lastChannel and lastTo", () => {
    const storePath = writeSessionStore({
      "agent:main:main": {
        sessionId: "main",
        updatedAt: Date.now(),
        lastChannel: "feishu",
        lastTo: "user:ou_test123",
        lastAccountId: "default",
      },
    });
    // Store migration moves agent:main:main with feishu delivery to
    // agent:main:feishu:direct:ou_test123 — query must use the open ID.
    const result = resolveCognitiveDeliveryTarget(makeCfg(storePath), "ou_test123");
    expect(result).toEqual({
      sessionKey: "agent:main:feishu:direct:ou_test123",
      channel: "feishu",
      to: "user:ou_test123",
      accountId: "default",
    });
  });

  it("returns undefined when session has no lastChannel", () => {
    const storePath = writeSessionStore({
      "agent:main:main": {
        sessionId: "main",
        updatedAt: Date.now(),
      },
    });
    const result = resolveCognitiveDeliveryTarget(makeCfg(storePath), "main");
    expect(result).toBeUndefined();
  });

  it("returns undefined when session has lastChannel 'none'", () => {
    const storePath = writeSessionStore({
      "agent:main:main": {
        sessionId: "main",
        updatedAt: Date.now(),
        lastChannel: "none",
        lastTo: "user:ou_test",
      },
    });
    const result = resolveCognitiveDeliveryTarget(makeCfg(storePath), "main");
    expect(result).toBeUndefined();
  });

  it("returns undefined when session has lastChannel but no lastTo", () => {
    const storePath = writeSessionStore({
      "agent:main:main": {
        sessionId: "main",
        updatedAt: Date.now(),
        lastChannel: "feishu",
      },
    });
    const result = resolveCognitiveDeliveryTarget(makeCfg(storePath), "main");
    expect(result).toBeUndefined();
  });

  it("returns undefined when no session exists for userId", () => {
    const storePath = writeSessionStore({});
    const result = resolveCognitiveDeliveryTarget(makeCfg(storePath), "unknown_user");
    expect(result).toBeUndefined();
  });

  it("skips subagent and cron session keys", () => {
    const storePath = writeSessionStore({
      "agent:main:subagent:abc": {
        sessionId: "sub1",
        updatedAt: Date.now(),
        lastChannel: "feishu",
        lastTo: "user:ou_test",
      },
      "agent:main:cron:daily": {
        sessionId: "cron1",
        updatedAt: Date.now(),
        lastChannel: "feishu",
        lastTo: "user:ou_test",
      },
    });
    const result = resolveCognitiveDeliveryTarget(makeCfg(storePath), "ou_test");
    expect(result).toBeUndefined();
  });

  it("returns undefined when querying non-existent user after migration", () => {
    const storePath = writeSessionStore({
      "agent:main:main": {
        sessionId: "main",
        updatedAt: Date.now(),
        lastChannel: "feishu",
        lastTo: "user:ou_real_user",
      },
    });
    // Migration moves agent:main:main → agent:main:feishu:direct:ou_real_user;
    // querying for a different user yields nothing.
    const result = resolveCognitiveDeliveryTarget(makeCfg(storePath), "ou_nonexistent");
    expect(result).toBeUndefined();
  });

  // U5 boundary: a Control UI-only session records lastChannel "webchat" and no lastTo;
  // webchat is not a deliverable channel, so there is no outbound target to resolve.
  it("returns undefined for a Control UI-only session (webchat, no lastTo)", () => {
    const storePath = writeSessionStore({
      "agent:main:ui:kaiji": { sessionId: "s1", updatedAt: Date.now(), lastChannel: "webchat" },
    });
    expect(resolveCognitiveDeliveryTarget(makeCfg(storePath), "kaiji")).toBeUndefined();
  });

  it("returns undefined when config is undefined", () => {
    const result = resolveCognitiveDeliveryTarget(undefined, "main");
    expect(result).toBeUndefined();
  });
});

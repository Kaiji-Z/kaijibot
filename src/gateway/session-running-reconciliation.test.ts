import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSessionStore, saveSessionStore, updateSessionStore } from "../config/sessions.js";
import type { SessionEntry } from "../config/sessions.js";
import type { KaijiBotConfig } from "../config/types.kaijibot.js";
import {
  closeLeftoverRunningSessions,
  closeLeftoverRunningSessionsOnStartup,
} from "./session-running-reconciliation.js";

// At gateway boot no run of this process is in flight, so a session row that still says
// `running` is a leftover: a process that died mid-run, or an end the best-effort writer never
// received. Nothing closed such rows — a production row stayed `running` for three days across
// two restarts and the Control UI showed the bot 「在干活」 the whole time (2027-01-02).

let root: string;

function cfgFor(storeRoot: string): KaijiBotConfig {
  return {
    session: { store: path.join(storeRoot, "agents", "{agentId}", "sessions", "sessions.json") },
    agents: { list: [{ id: "main", default: true }, { id: "ops" }] },
  } as KaijiBotConfig;
}

async function writeStore(agentId: string, entries: Record<string, SessionEntry>): Promise<string> {
  const sessionsDir = path.join(root, "agents", agentId, "sessions");
  await fs.mkdir(sessionsDir, { recursive: true });
  const storePath = await fs.realpath(sessionsDir).then((dir) => path.join(dir, "sessions.json"));
  await saveSessionStore(storePath, entries);
  return storePath;
}

// Fresh relative to the real clock: the store prunes entries not updated for a while on save.
function entry(overrides: Partial<SessionEntry> & { sessionId: string }): SessionEntry {
  return { updatedAt: Date.now() - 60_000, ...overrides };
}

const DAY = 24 * 60 * 60_000;
const NOW = Date.now();

describe("closeLeftoverRunningSessions", () => {
  let tempDir: string | undefined;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-running-reconcile-"));
    root = path.join(tempDir, "state");
  });

  afterEach(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("closes a row left running by a dead process as killed, in every agent's store", async () => {
    const idle = entry({ sessionId: "s-idle", status: "done", endedAt: NOW - DAY });
    const quiet = entry({ sessionId: "s-quiet", label: "Feishu" });
    const mainPath = await writeStore("main", {
      "agent:main:cron:9a34": entry({
        sessionId: "s-stuck",
        status: "running",
        startedAt: NOW - 3 * DAY,
        updatedAt: NOW - 10 * 60_000,
        model: "glm-5.4",
      }),
      "agent:main:main": idle,
      "agent:main:feishu:direct:ou_1": quiet,
    });
    const opsPath = await writeStore("ops", {
      "agent:ops:main": entry({ sessionId: "s-ops", status: "running", startedAt: NOW - 1000 }),
    });

    const report = await closeLeftoverRunningSessions({ cfg: cfgFor(root), nowMs: NOW });

    expect(report.stores).toBe(2);
    expect(report.failed).toEqual([]);
    expect(report.closed.map((row) => row.sessionKey).toSorted()).toEqual([
      "agent:main:cron:9a34",
      "agent:ops:main",
    ]);

    const main = loadSessionStore(mainPath, { skipCache: true });
    const stuck = main["agent:main:cron:9a34"];
    expect(stuck.status).toBe("killed");
    expect(stuck.endedAt).toBe(NOW);
    expect(stuck.updatedAt).toBe(NOW);
    // Settled as the gateway's own kill would settle it: the end it was given minus its start.
    expect(stuck.runtimeMs).toBe(3 * DAY);
    // The row is otherwise the row it was.
    expect(stuck.model).toBe("glm-5.4");
    expect(stuck.startedAt).toBe(NOW - 3 * DAY);

    // Rows that were not running are not touched.
    expect(main["agent:main:main"]).toEqual(idle);
    expect(main["agent:main:feishu:direct:ou_1"]).toEqual(quiet);

    const ops = loadSessionStore(opsPath, { skipCache: true });
    expect(ops["agent:ops:main"].status).toBe("killed");
    expect(ops["agent:ops:main"].runtimeMs).toBe(NOW - (NOW - 1000));
    expect(ops["agent:ops:main"].abortedLastRun).toBeUndefined();
  });

  it("leaves the subagent abort flag alone — it is what orphan recovery reads", async () => {
    const storePath = await writeStore("main", {
      "agent:main:subagent:child": entry({
        sessionId: "s-child",
        status: "running",
        startedAt: NOW - 5000,
        abortedLastRun: true,
      }),
    });

    await closeLeftoverRunningSessions({ cfg: cfgFor(root), nowMs: NOW });

    const child = loadSessionStore(storePath, { skipCache: true })["agent:main:subagent:child"];
    expect(child.status).toBe("killed");
    expect(child.abortedLastRun).toBe(true);
  });

  it("does not write a store that has no leftover", async () => {
    await writeStore("main", {
      "agent:main:main": entry({ sessionId: "s-idle", status: "done" }),
    });
    await writeStore("ops", {});
    const writes: string[] = [];

    const report = await closeLeftoverRunningSessions({
      cfg: cfgFor(root),
      nowMs: NOW,
      updateStore: async (storePath, mutator) => {
        writes.push(storePath);
        return await updateSessionStore(storePath, mutator);
      },
    });

    expect(report).toEqual({ stores: 2, closed: [], failed: [] });
    expect(writes).toEqual([]);
  });

  it("reports a store it could not settle and goes on with the others", async () => {
    await writeStore("main", {
      "agent:main:cron:x": entry({ sessionId: "s-x", status: "running", startedAt: NOW - 1 }),
    });
    await writeStore("ops", {
      "agent:ops:main": entry({ sessionId: "s-ops", status: "running", startedAt: NOW - 1 }),
    });

    const report = await closeLeftoverRunningSessions({
      cfg: cfgFor(root),
      nowMs: NOW,
      updateStore: async (storePath, mutator) => {
        if (storePath.includes(`${path.sep}main${path.sep}`)) {
          throw Object.assign(new Error("EACCES: sessions.json"), { code: "EACCES" });
        }
        return await updateSessionStore(storePath, mutator);
      },
    });

    expect(report.stores).toBe(2);
    expect(report.closed.map((row) => row.sessionKey)).toEqual(["agent:ops:main"]);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.storePath).toContain(`${path.sep}main${path.sep}`);
    expect(report.failed[0]?.error).toContain("EACCES");
  });

  it("a row whose start is missing or in the future gets no runtime, never a negative one", async () => {
    const storePath = await writeStore("main", {
      "agent:main:a": entry({ sessionId: "s-a", status: "running", startedAt: NOW + 60_000 }),
      "agent:main:b": entry({ sessionId: "s-b", status: "running", runtimeMs: 4321 }),
    });

    await closeLeftoverRunningSessions({ cfg: cfgFor(root), nowMs: NOW });

    const store = loadSessionStore(storePath, { skipCache: true });
    expect(store["agent:main:a"].status).toBe("killed");
    expect(store["agent:main:a"].runtimeMs).toBeUndefined();
    expect(store["agent:main:b"].status).toBe("killed");
    expect(store["agent:main:b"].runtimeMs).toBe(4321);
  });
});

describe("closeLeftoverRunningSessionsOnStartup (the boot step)", () => {
  let tempDir: string | undefined;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "kaijibot-running-reconcile-boot-"));
    root = path.join(tempDir, "state");
  });

  afterEach(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("says which rows it closed, and nothing when there were none", async () => {
    await writeStore("main", {
      "agent:main:cron:9a34": entry({
        sessionId: "s-stuck",
        status: "running",
        startedAt: NOW - DAY,
      }),
    });
    await writeStore("ops", {});
    const warnings: string[] = [];

    await closeLeftoverRunningSessionsOnStartup({
      cfg: cfgFor(root),
      nowMs: NOW,
      warn: (message) => warnings.push(message),
    });

    expect(warnings).toEqual([
      "closed 1 session row(s) left running by a previous gateway: agent:main:cron:9a34",
    ]);
  });

  it("says nothing when no row was left running", async () => {
    await writeStore("main", {});
    const warnings: string[] = [];

    await closeLeftoverRunningSessionsOnStartup({
      cfg: cfgFor(root),
      nowMs: NOW,
      warn: (message) => warnings.push(message),
    });

    expect(warnings).toEqual([]);
  });

  it("a store it could not settle is one warning, not a failed boot", async () => {
    await writeStore("main", {
      "agent:main:cron:9a34": entry({
        sessionId: "s-stuck",
        status: "running",
        startedAt: NOW - DAY,
      }),
    });
    const warnings: string[] = [];

    await closeLeftoverRunningSessionsOnStartup({
      cfg: cfgFor(root),
      nowMs: NOW,
      warn: (message) => warnings.push(message),
      updateStore: async () => {
        throw new Error("EACCES: sessions.json");
      },
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("could not be closed in");
    expect(warnings[0]).toContain("EACCES");
  });

  it("a sweep that throws is a warning too — the gateway still starts", async () => {
    const warnings: string[] = [];

    // A config the store discovery cannot read (typed as what the boot hands over; a malformed
    // object is exactly what a defensive boot step is for).
    await expect(
      closeLeftoverRunningSessionsOnStartup({
        cfg: null as unknown as KaijiBotConfig,
        nowMs: NOW,
        warn: (message) => warnings.push(message),
      }),
    ).resolves.toBeUndefined();

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("leftover running session cleanup failed on startup");
  });
});

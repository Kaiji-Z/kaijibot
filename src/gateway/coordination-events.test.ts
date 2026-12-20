import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAttentionRegistry } from "./attention-registry.js";
import { attachCoordinationEvents } from "./coordination-events.js";
import { createCoordinationStore } from "./coordination-store.js";

// Spec §8.4 glue: a run start attaches a queued handoff to that run; a run end settles it
// and surfaces the handoff.done attention item with the matching outcome.

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("coordination events glue", () => {
  it("queued → running on run start → done on run end, with handoff.done surfaced", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "coord-events-"));
    tempDirs.push(dir);
    const registry = createAttentionRegistry();
    const store = createCoordinationStore({
      filePath: path.join(dir, "coordination.json"),
      listAgentIds: () => ["main", "writer"],
      createRoomSession: async () => "",
      // No runId → the handoff queues.
      sendMessage: async () => ({ status: "queued" }),
      logWarn: () => {},
    });
    attachCoordinationEvents({ registry, store });

    const record = await store.handoff({
      fromAgentId: "main",
      toAgentId: "writer",
      message: "接力",
    });
    expect(record.status).toBe("queued");

    // The run starts on writer's main session: the queued handoff attaches to it. The glue
    // settles asynchronously — poll for the store to catch up.
    registry.observe("agent", {
      runId: "run-1",
      stream: "lifecycle",
      sessionKey: "agent:writer:main",
      ts: Date.now(),
      data: { event: "start" },
    });
    await expect.poll(async () => (await store.get()).handoffs[0].status).toBe("running");
    const afterStart = await store.get();
    expect(afterStart.handoffs[0].runId).toBe("run-1");

    // The run ends: the record settles and the registry gains a handoff.done item.
    registry.observe("agent", {
      runId: "run-1",
      stream: "lifecycle",
      sessionKey: "agent:writer:main",
      ts: Date.now() + 1_000,
      data: { event: "end" },
    });
    await expect.poll(async () => (await store.get()).handoffs[0].status).toBe("done");
    const done = registry.get(`handoff.done:${record.id}`);
    expect(done?.status).toBe("open");
    expect(done?.detail.kind).toBe("handoff.done");
    expect(done?.detail.outcome).toBe("done");
    expect(done?.detail.runId).toBe("run-1");

    store.dispose();
    registry.dispose();
  });

  it("a failed run settles the handoff as failed with the same outcome", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "coord-events-"));
    tempDirs.push(dir);
    const registry = createAttentionRegistry();
    const store = createCoordinationStore({
      filePath: path.join(dir, "coordination.json"),
      listAgentIds: () => ["main", "writer"],
      createRoomSession: async () => "",
      sendMessage: async () => ({ runId: "run-2", status: "started" }),
      logWarn: () => {},
    });
    attachCoordinationEvents({ registry, store });

    const record = await store.handoff({ toAgentId: "writer", message: "会失败" });
    expect(record.status).toBe("running");
    registry.observe("agent", {
      runId: "run-2",
      stream: "lifecycle",
      sessionKey: "agent:writer:main",
      ts: Date.now(),
      data: { event: "error", error: { message: "boom" } },
    });
    await expect.poll(async () => (await store.get()).handoffs[0].status).toBe("failed");
    expect(registry.get(`handoff.done:${record.id}`)?.detail.outcome).toBe("failed");

    store.dispose();
    registry.dispose();
  });
});

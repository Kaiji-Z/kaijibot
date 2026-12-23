import { afterEach, describe, expect, it, vi } from "vitest";
import { createAttentionRegistry, LONG_RUN_MS, type RunEndedInfo } from "./attention-registry.js";
import type { AttentionItem } from "./protocol/schema/attention.js";

// Spec §8.7 registry rows: generation rules (one case per fold-table row), retention with a
// fake clock, ack boundaries, rebuild, liveness. The registry is pure/in-memory — no gateway.

afterEach(() => {
  vi.useRealTimers();
});

function makeRegistry(nowMs = 1_000_000) {
  let clock = nowMs;
  const registry = createAttentionRegistry({ now: () => clock });
  const advance = (ms: number) => {
    clock += ms;
  };
  const changes: Array<{ item: AttentionItem; reason: string }> = [];
  registry.onChange((item, reason) => changes.push({ item, reason }));
  return { registry, advance, changes, clockNow: () => clock };
}

const lifecycle = (runId: string, phase: string, extra: Record<string, unknown> = {}) => ({
  runId,
  stream: "lifecycle",
  data: { phase, ...extra },
  sessionKey: "agent:main:main",
  seq: 1,
  ts: 1_000_000,
});

describe("attention registry generation rules", () => {
  it("exec.approval.requested creates an open approval.exec item; resolved flips it", () => {
    const { registry, changes } = makeRegistry();
    registry.observe("exec.approval.requested", {
      id: "ap-1",
      request: { command: "git status", cwd: "/repo", agentId: "main" },
      createdAtMs: 1_000_000,
      expiresAtMs: 1_060_000,
    });
    const item = registry.get("approval.exec:ap-1");
    expect(item?.status).toBe("open");
    expect(item?.kind).toBe("approval.exec");
    expect(item?.agentId).toBe("main");
    expect(item?.detail).toMatchObject({
      kind: "approval.exec",
      approvalId: "ap-1",
      command: "git status",
      cwd: "/repo",
    });
    expect(changes.at(-1)?.reason).toBe("added");

    registry.observe("exec.approval.resolved", { id: "ap-1", decision: "allow-once" });
    expect(registry.get("approval.exec:ap-1")?.status).toBe("resolved");
    expect(changes.at(-1)?.reason).toBe("resolved");
  });

  it("plugin approval events create approval.plugin items with severity", () => {
    const { registry } = makeRegistry();
    registry.observe("plugin.approval.requested", {
      id: "plugin:u1",
      request: { pluginId: "p1", title: "t", description: "d", severity: "warning" },
      createdAtMs: 1_000_000,
      expiresAtMs: 1_060_000,
    });
    const item = registry.get("approval.plugin:plugin:u1");
    expect(item?.kind).toBe("approval.plugin");
    expect(item?.detail).toMatchObject({
      kind: "approval.plugin",
      pluginId: "p1",
      severity: "warning",
    });

    registry.observe("plugin.approval.resolved", { id: "plugin:u1", decision: "deny" });
    expect(registry.get("approval.plugin:plugin:u1")?.status).toBe("resolved");
  });

  it("device and node pairing events create pairing items with the right source", () => {
    const { registry } = makeRegistry();
    registry.observe("device.pair.requested", {
      requestId: "req-1",
      deviceId: "dev-1",
      displayName: "phone",
      platform: "android",
      clientId: "kaijibot-control-ui",
      ts: 1_000_000,
    });
    expect(registry.get("pairing:device:req-1")?.detail).toMatchObject({
      kind: "pairing",
      requestId: "req-1",
      source: "device",
      displayName: "phone",
    });

    registry.observe("node.pair.requested", {
      requestId: "req-2",
      nodeId: "node-1",
      displayName: "mac",
      ts: 1_000_001,
    });
    expect(registry.get("pairing:node:req-2")?.detail).toMatchObject({
      kind: "pairing",
      requestId: "req-2",
      source: "node",
    });

    registry.observe("device.pair.resolved", { requestId: "req-1", decision: "approved" });
    registry.observe("node.pair.resolved", { requestId: "req-2", decision: "rejected" });
    expect(registry.get("pairing:device:req-1")?.status).toBe("resolved");
    expect(registry.get("pairing:node:req-2")?.status).toBe("resolved");
  });

  it("failed runs create one run.error item even when both lifecycle and chat report it", () => {
    const { registry } = makeRegistry();
    registry.observe("agent", lifecycle("r1", "start", { startedAt: 1_000_000 }));
    registry.observe("agent", lifecycle("r1", "error", { error: { message: "boom" } }));
    registry.observe("chat", {
      runId: "r1",
      sessionKey: "agent:main:main",
      seq: 2,
      state: "error",
      errorMessage: "boom",
    });
    const items = registry.list("all");
    const errors = items.filter((item) => item.kind === "run.error");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.id).toBe("run.error:r1");
    expect(errors[0]?.agentId).toBe("main");
    expect(errors[0]?.detail).toMatchObject({ kind: "run.error", errorMessage: "boom" });
  });

  it("chat error without a lifecycle frame still creates the run.error item", () => {
    const { registry } = makeRegistry();
    registry.observe("chat", {
      runId: "r2",
      sessionKey: "agent:writer:main",
      seq: 1,
      state: "error",
    });
    const error = registry.get("run.error:r2");
    expect(error?.status).toBe("open");
    expect(error?.agentId).toBe("writer");
    expect(error?.detail).toMatchObject({ errorMessage: "run failed" });
  });

  it("run.done only for runs with a known start and duration >= LONG_RUN_MS", () => {
    const long = makeRegistry();
    long.registry.observe("agent", lifecycle("long", "start", { startedAt: 1_000_000 }));
    long.advance(LONG_RUN_MS + 1);
    long.registry.observe("chat", {
      runId: "long",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "final",
      message: { role: "assistant", content: [{ type: "text", text: "done!" }] },
    });
    const done = long.registry.get("run.done:long");
    expect(done?.status).toBe("open");
    expect(done?.detail).toMatchObject({
      kind: "run.done",
      durationMs: LONG_RUN_MS + 1,
      preview: "done!",
    });

    const short = makeRegistry();
    short.registry.observe("agent", lifecycle("short", "start", { startedAt: 1_000_000 }));
    short.advance(5_000);
    short.registry.observe("chat", {
      runId: "short",
      sessionKey: "agent:main:main",
      seq: 2,
      state: "final",
      message: { role: "assistant", content: [{ type: "text", text: "quick" }] },
    });
    expect(short.registry.get("run.done:short")).toBeUndefined();
  });

  it("the gateway-injected failure message folds as run.error (no-key path, erratum R2)", () => {
    const { registry } = makeRegistry();
    registry.observe("chat", {
      runId: "inject-m1",
      sessionKey: "agent:main:main",
      seq: 0,
      state: "final",
      message: {
        role: "assistant",
        provider: "kaijibot",
        model: "gateway-injected",
        content: [
          {
            type: "text",
            text: "⚠️ Agent failed before reply: no model key.\nLogs: kaijibot logs --follow",
          },
        ],
      },
    });
    const item = registry.get("run.error:inject-m1");
    expect(item?.status).toBe("open");
    expect(item?.agentId).toBe("main");
    expect(item?.detail).toMatchObject({
      kind: "run.error",
      errorMessage: "Agent failed before reply: no model key.\nLogs: kaijibot logs --follow",
    });
    expect(registry.get("run.done:inject-m1")).toBeUndefined();
  });

  it("a plain chat.inject note (no warning glyph) folds as done, not run.error", () => {
    const { registry } = makeRegistry();
    registry.observe("chat", {
      runId: "inject-m2",
      sessionKey: "agent:main:main",
      seq: 0,
      state: "final",
      message: {
        role: "assistant",
        provider: "kaijibot",
        model: "gateway-injected",
        content: [{ type: "text", text: "handoff note from the operator" }],
      },
    });
    expect(registry.get("run.error:inject-m2")).toBeUndefined();
  });

  it("a real reply that starts with a warning sign is a finished run, not a failure", () => {
    const { registry } = makeRegistry();
    const ended: RunEndedInfo[] = [];
    registry.onRunEnded((run) => ended.push(run));
    registry.observe("agent", lifecycle("r9", "start", { startedAt: 1_000_000 }));
    registry.observe("chat", {
      runId: "r9",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "final",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "⚠️ 注意：配置还没有保存。" }],
      },
    });
    expect(registry.get("run.error:r9")).toBeUndefined();
    expect(ended).toHaveLength(1);
    expect(ended[0]?.outcome).toBe("done");
  });

  it("aborted runs create nothing", () => {
    const { registry } = makeRegistry();
    registry.observe("agent", lifecycle("r3", "start", { startedAt: 1_000_000 }));
    registry.observe("chat", {
      runId: "r3",
      sessionKey: "agent:main:main",
      seq: 3,
      state: "aborted",
    });
    expect(registry.list("all").filter((item) => item.kind !== "approval.exec")).toHaveLength(0);
  });

  it("a run whose lifecycle frame lacks sessionKey gets it from sessions.changed", () => {
    const { registry } = makeRegistry();
    registry.observe("agent", {
      runId: "r4",
      stream: "lifecycle",
      data: { phase: "start", startedAt: 1_000_000 },
      seq: 1,
      ts: 1_000_000,
    });
    registry.observe("sessions.changed", {
      sessionKey: "agent:writer:main",
      phase: "start",
      runId: "r4",
      ts: 1_000_001,
    });
    registry.observe("agent", {
      runId: "r4",
      stream: "lifecycle",
      data: { phase: "error", error: { message: "x" } },
      seq: 2,
      ts: 1_000_002,
    });
    expect(registry.get("run.error:r4")?.agentId).toBe("writer");
  });

  it("a session going back to running resolves its open run.error", () => {
    const { registry } = makeRegistry();
    registry.observe("chat", {
      runId: "r5",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "error",
      errorMessage: "x",
    });
    expect(registry.get("run.error:r5")?.status).toBe("open");
    registry.observe("sessions.changed", {
      sessionKey: "agent:main:main",
      phase: "start",
      runId: "r6",
      ts: 1_000_005,
    });
    expect(registry.get("run.error:r5")?.status).toBe("resolved");
  });

  it("a session row that was running before the error does not resolve it", () => {
    // Live 2026-12-23: a run failed 30 ms after it started. The session entry keeps 「running」
    // until the error's retry grace is over, so the row a new subscriber is replayed — and the
    // mirrors of the failed run itself — still said running, and each one resolved the error
    // that had just been raised (7 of 9 runs lost their notice).
    const { registry, changes } = makeRegistry();
    registry.observe("agent", lifecycle("r8", "start", { startedAt: 1_000_000 }));
    registry.observe("agent", {
      runId: "r8",
      stream: "lifecycle",
      data: { phase: "error", error: { message: "no key" }, endedAt: 1_000_030 },
      sessionKey: "agent:main:main",
      seq: 2,
      ts: 1_000_030,
    });
    expect(registry.get("run.error:r8")?.status).toBe("open");
    const staleRow = {
      sessionKey: "agent:main:main",
      phase: "message",
      ts: 1_015_000,
      status: "running",
      startedAt: 1_000_000,
      session: { key: "agent:main:main", status: "running", startedAt: 1_000_000 },
    };
    registry.observe("sessions.changed", staleRow);
    registry.observe("sessions.changed", { ...staleRow, ts: 1_030_000 });
    expect(registry.get("run.error:r8")?.status).toBe("open");
    expect(changes.at(-1)?.reason).toBe("added");
    // A row that says running but not since when proves nothing either.
    registry.observe("sessions.changed", {
      sessionKey: "agent:main:main",
      phase: "message",
      ts: 1_040_000,
      status: "running",
    });
    expect(registry.get("run.error:r8")?.status).toBe("open");
  });

  it("an earlier error is resolved by a run that starts after it, whether or not anyone watches the session", () => {
    // 「Back to running」 used to ride on sessions.changed, which is only sent when a client
    // subscribes — with nobody watching, an error that the retry healed stayed open for good.
    const { registry } = makeRegistry();
    registry.observe("agent", lifecycle("r10", "start", { startedAt: 1_000_000 }));
    registry.observe("agent", {
      runId: "r10",
      stream: "lifecycle",
      data: { phase: "error", error: { message: "x" } },
      sessionKey: "agent:main:main",
      seq: 2,
      ts: 1_000_100,
    });
    registry.observe("agent", lifecycle("r10", "start", { startedAt: 1_002_000 }));
    expect(registry.get("run.error:r10")?.status).toBe("resolved");
    registry.observe("agent", lifecycle("r10", "end"));
    expect(registry.list("all").map((item) => item.id)).toEqual(["run.error:r10"]);
    expect(registry.get("run.error:r10")?.status).toBe("resolved");
  });

  it("a retried run reports its final failure again", () => {
    // Live 2026-12-22: a 429 was retried under one run id. The retry's start resolved the first
    // error and the final failure was folded as 「already ended」 — nothing was left to tell.
    const { registry, changes } = makeRegistry();
    registry.observe("agent", lifecycle("r11", "start", { startedAt: 1_000_000 }));
    registry.observe("agent", lifecycle("r11", "error", { error: { message: "429 (1/4)" } }));
    expect(registry.get("run.error:r11")?.status).toBe("open");
    // The gateway announces the retry the way it announces any start: the lifecycle frame first,
    // then the session row to whoever subscribes to the session.
    registry.observe("agent", {
      ...lifecycle("r11", "start", { startedAt: 1_002_000 }),
      ts: 1_002_000,
    });
    registry.observe("sessions.changed", {
      sessionKey: "agent:main:main",
      phase: "start",
      runId: "r11",
      ts: 1_002_000,
      startedAt: 1_002_000,
      status: "running",
    });
    // The retry makes the first failure stale.
    expect(registry.get("run.error:r11")?.status).toBe("resolved");
    registry.observe("agent", {
      ...lifecycle("r11", "error", { error: { message: "429 (4/4)" } }),
      ts: 1_006_000,
    });
    const item = registry.get("run.error:r11");
    expect(item?.status).toBe("open");
    expect(item?.detail).toMatchObject({ errorMessage: "429 (4/4)" });
    expect(changes.at(-1)?.reason).toBe("updated");
  });

  it("fires onRunEnded subscribers once per run", () => {
    const { registry } = makeRegistry();
    const ended: RunEndedInfo[] = [];
    registry.onRunEnded((run) => ended.push(run));
    registry.observe("agent", lifecycle("r7", "start", { startedAt: 1_000_000 }));
    registry.observe("chat", {
      runId: "r7",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "final",
    });
    registry.observe("agent", lifecycle("r7", "end"));
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({
      runId: "r7",
      sessionKey: "agent:main:main",
      outcome: "done",
    });
  });
});

describe("attention registry retention and cap", () => {
  it("resolved items are pruned after an hour, acknowledged after 24", () => {
    const { registry, advance } = makeRegistry();
    registry.observe("exec.approval.requested", {
      id: "ap-2",
      request: { command: "ls" },
      createdAtMs: 1_000_000,
      expiresAtMs: 1_060_000,
    });
    registry.observe("exec.approval.resolved", { id: "ap-2" });
    advance(3_599_998);
    registry.observe("chat", {
      runId: "keep",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "error",
      errorMessage: "e",
    });
    // Just under the resolved TTL the item is still there.
    expect(registry.get("approval.exec:ap-2")?.status).toBe("resolved");
    advance(3);
    registry.ack("run.error:keep");
    expect(registry.get("run.error:keep")?.status).toBe("acknowledged");
    expect(registry.get("approval.exec:ap-2")).toBeUndefined();
    advance(86_400_000 + 1);
    registry.observe("chat", {
      runId: "keep2",
      sessionKey: "agent:main:main",
      seq: 2,
      state: "error",
      errorMessage: "e2",
    });
    expect(registry.get("run.error:keep")).toBeUndefined();
    expect(registry.get("run.error:keep2")?.status).toBe("open");
  });

  it("drops the oldest non-open items first past the cap", () => {
    const { registry } = makeRegistry();
    for (let i = 0; i < 205; i += 1) {
      registry.observe("chat", {
        runId: `err-${i}`,
        sessionKey: "agent:main:main",
        seq: i,
        state: "error",
        errorMessage: `e${i}`,
      });
    }
    expect(registry.list("all").length).toBeLessThanOrEqual(200);
    // The newest errors survive; the earliest ones were dropped.
    expect(registry.get("run.error:err-204")).toBeDefined();
    expect(registry.get("run.error:err-0")).toBeUndefined();
    // An open approval survives a full list even when errors were dropped.
    registry.observe("exec.approval.requested", {
      id: "ap-open",
      request: { command: "ls" },
      createdAtMs: 1_000_000,
      expiresAtMs: 1_060_000,
    });
    expect(registry.get("approval.exec:ap-open")?.status).toBe("open");
  });

  it("every dropped item is announced as removed — by the cap and by the TTL", () => {
    const { registry, changes } = makeRegistry();
    for (let i = 0; i < 205; i += 1) {
      registry.observe("chat", {
        runId: `ev-${i}`,
        sessionKey: "agent:main:main",
        seq: i,
        state: "error",
        errorMessage: `e${i}`,
      });
    }
    const evicted = changes
      .filter((change) => change.reason === "removed")
      .map((change) => change.item.id);
    // The five oldest open errors made room for the newest ones, each announced once.
    expect(evicted.toSorted()).toEqual([0, 1, 2, 3, 4].map((index) => `run.error:ev-${index}`));
    expect(changes.filter((change) => change.reason === "added")).toHaveLength(205);

    const expired = makeRegistry();
    expired.registry.observe("exec.approval.requested", {
      id: "ap-3",
      request: { command: "ls" },
      createdAtMs: 1_000_000,
      expiresAtMs: 1_060_000,
    });
    expired.registry.observe("exec.approval.resolved", { id: "ap-3" });
    expired.advance(3_600_001);
    // Any later change runs the sweep.
    expired.registry.observe("chat", {
      runId: "tick",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "error",
      errorMessage: "e",
    });
    expect(
      expired.changes
        .filter((change) => change.reason === "removed")
        .map((change) => change.item.id),
    ).toEqual(["approval.exec:ap-3"]);
  });

  it("the fold bookkeeping is swept along with the items", () => {
    const { registry, advance, clockNow } = makeRegistry();
    for (let i = 0; i < 205; i += 1) {
      registry.observe("chat", {
        runId: `old-${i}`,
        sessionKey: "agent:main:main",
        seq: i,
        state: "error",
        errorMessage: `e${i}`,
      });
    }
    registry.observe("sessions.changed", {
      sessionKey: "agent:writer:main",
      phase: "end",
      runId: "old-204",
      ts: 1_000_000,
    });
    advance(86_400_002);
    // Later changes run the sweep over the ended runs, the error index and the session
    // tracks; a session that comes back must still be handled.
    registry.observe("chat", {
      runId: "late",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "error",
      errorMessage: "late",
    });
    registry.observe("sessions.changed", {
      sessionKey: "agent:writer:main",
      phase: "start",
      runId: "late-2",
      ts: clockNow(),
    });
    expect(registry.get("run.error:late")?.status).toBe("open");
    expect(registry.ack("run.error:late").ok).toBe(true);
  });
});

describe("attention registry ack boundaries", () => {
  it("notice kinds acknowledge; approvals and pairings refuse", () => {
    const { registry } = makeRegistry();
    registry.observe("chat", {
      runId: "r8",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "error",
      errorMessage: "x",
    });
    registry.observe("exec.approval.requested", {
      id: "ap-3",
      request: { command: "ls" },
      createdAtMs: 1_000_000,
      expiresAtMs: 1_060_000,
    });
    registry.observe("device.pair.requested", { requestId: "rq-9", deviceId: "d", ts: 1 });

    expect(registry.ack("run.error:r8")).toMatchObject({ ok: true });
    expect(registry.get("run.error:r8")?.status).toBe("acknowledged");
    expect(registry.ack("approval.exec:ap-3")).toMatchObject({ ok: false });
    expect(registry.get("approval.exec:ap-3")?.status).toBe("open");
    expect(registry.ack("pairing:device:rq-9")).toMatchObject({ ok: false });
    expect(registry.ack("attention:nonsense")).toMatchObject({ ok: false });
  });

  it("ackAllNotices counts only open notice items", () => {
    const { registry } = makeRegistry();
    registry.observe("chat", {
      runId: "a",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "error",
      errorMessage: "x",
    });
    registry.observe("chat", {
      runId: "b",
      sessionKey: "agent:main:main",
      seq: 2,
      state: "error",
      errorMessage: "y",
    });
    registry.observe("exec.approval.requested", {
      id: "ap-4",
      request: { command: "ls" },
      createdAtMs: 1,
      expiresAtMs: 2,
    });
    expect(registry.ackAllNotices()).toBe(2);
    expect(registry.ackAllNotices()).toBe(0);
  });
});

describe("attention registry rebuild and liveness", () => {
  it("rebuild creates open items from the three pending lists", () => {
    const { registry } = makeRegistry();
    registry.rebuild({
      execApprovals: [{ id: "re-1", request: { command: "make" }, createdAtMs: 1, expiresAtMs: 2 }],
      pluginApprovals: [
        { id: "plugin:re-2", request: { pluginId: "p" }, createdAtMs: 1, expiresAtMs: 2 },
      ],
      pairing: [
        { requestId: "rp-1", deviceId: "d1", ts: 1 },
        { requestId: "rp-2", nodeId: "n1", ts: 2 },
      ],
    });
    expect(registry.get("approval.exec:re-1")?.status).toBe("open");
    expect(registry.get("approval.plugin:plugin:re-2")?.status).toBe("open");
    expect(registry.get("pairing:device:rp-1")?.status).toBe("open");
    expect(registry.get("pairing:node:rp-2")?.status).toBe("open");
    // Must-handle kinds sort first, newest createdAt first.
    const top = registry.list("open").map((item) => item.kind);
    expect(new Set(top.slice(0, 4))).toEqual(
      new Set(["approval.exec", "approval.plugin", "pairing", "pairing"]),
    );
  });

  it("refreshLiveness resolves approval/pairing items whose source is gone", async () => {
    const pending = new Set(["re-3"]);
    const { registry } = makeRegistry();
    registry.setLivenessChecker(async (kind, id) => {
      if (kind === "approval.exec") {
        return pending.has(id);
      }
      if (kind === "pairing") {
        return id === "device:rp-3";
      }
      return true;
    });
    registry.observe("exec.approval.requested", {
      id: "re-3",
      request: { command: "x" },
      createdAtMs: 1,
      expiresAtMs: 2,
    });
    registry.observe("exec.approval.requested", {
      id: "re-4",
      request: { command: "y" },
      createdAtMs: 1,
      expiresAtMs: 2,
    });
    registry.observe("device.pair.requested", { requestId: "rp-3", deviceId: "d", ts: 1 });
    await registry.refreshLiveness();
    expect(registry.get("approval.exec:re-3")?.status).toBe("open");
    expect(registry.get("approval.exec:re-4")?.status).toBe("resolved");
    expect(registry.get("pairing:device:rp-3")?.status).toBe("open");
  });
});

describe("attention registry handoff and ordering", () => {
  it("upsertHandoffDone creates/updates a handoff.done notice ackable via ack", () => {
    const { registry } = makeRegistry();
    registry.upsertHandoffDone({
      id: "h1",
      fromAgentId: "main",
      toAgentId: "writer",
      outcome: "done",
    });
    const item = registry.get("handoff.done:h1");
    expect(item?.detail).toMatchObject({
      kind: "handoff.done",
      handoffId: "h1",
      toAgentId: "writer",
      outcome: "done",
    });
    expect(registry.ack("handoff.done:h1")).toMatchObject({ ok: true });
  });

  it("list sorts must-handle before notices, then newest first, and honors limit", () => {
    const { registry } = makeRegistry();
    registry.observe("chat", {
      runId: "n1",
      sessionKey: "agent:main:main",
      seq: 1,
      state: "error",
      errorMessage: "x",
    });
    registry.observe("device.pair.requested", { requestId: "p1", deviceId: "d", ts: 1 });
    const open = registry.list("open");
    expect(open[0]?.kind).toBe("pairing");
    expect(registry.list("open", 1)).toHaveLength(1);
    expect(registry.list("all").some((item) => item.kind === "run.error")).toBe(true);
    expect(registry.list("open").every((item) => item.status === "open")).toBe(true);
  });
});

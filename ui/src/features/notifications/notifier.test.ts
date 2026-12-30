import { describe, expect, it, vi } from "vitest";
import type { AttentionItem, AttentionKind } from "../../domain/types.ts";
import { i18n } from "../../i18n/index.ts";
import {
  createNotifier,
  RUN_ERROR_MERGE_MS,
  type ChatFinalPayload,
  type NotificationPort,
  type NotifierDeps,
  type ShownNotification,
} from "./notifier.ts";

// Spec §4.5: two channels, both only while the page is hidden and permitted; run.error merges
// per bot within 10 minutes; a run's done item swallows its own final reply; the click routes
// per the table and acks the notice kinds.

function item(kind: AttentionKind, over: Partial<AttentionItem> = {}): AttentionItem {
  return {
    id: `${kind}:test`,
    kind,
    status: "open",
    createdAt: 1,
    updatedAt: 1,
    detail: {},
    ...over,
  };
}

function makePort(permission = "granted") {
  const shown: ShownNotification[] = [];
  const port: NotificationPort = {
    permission: () => permission,
    show: (notification) => shown.push(notification),
  };
  return { shown, port };
}

function makeDeps(port: NotificationPort, over: Partial<NotifierDeps> = {}): NotifierDeps {
  return {
    port,
    hidden: () => true,
    now: () => 1_000_000_000_000,
    settings: () => ({ master: true, must: true, reminders: true }),
    route: vi.fn(),
    ack: vi.fn(),
    ...over,
  };
}

const final = (over: Partial<ChatFinalPayload> = {}): ChatFinalPayload => ({
  runId: "r1",
  sessionKey: "agent:main:main",
  message: { role: "assistant", content: "the answer is 42" },
  ...over,
});

describe("createNotifier", () => {
  it("sends nothing while the page is visible (the foreground rule of §4.5)", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port, { hidden: () => false });
    const notifier = createNotifier(deps);
    notifier.handleAttentionItem(item("approval.exec"), "added");
    notifier.handleChatFinal(final());
    expect(shown).toHaveLength(0);
  });

  it("needs the granted permission even when hidden", () => {
    for (const permission of ["denied", "default", "unsupported"]) {
      const { shown, port } = makePort(permission);
      const notifier = createNotifier(makeDeps(port));
      notifier.handleAttentionItem(item("approval.exec"), "added");
      notifier.handleChatFinal(final());
      expect(shown, permission).toHaveLength(0);
    }
  });

  it("the master switch mutes both channels", () => {
    const { shown, port } = makePort();
    const notifier = createNotifier(
      makeDeps(port, { settings: () => ({ master: false, must: true, reminders: true }) }),
    );
    notifier.handleAttentionItem(item("approval.exec"), "added");
    notifier.handleAttentionItem(item("run.error", { agentId: "main" }), "added");
    notifier.handleChatFinal(final());
    expect(shown).toHaveLength(0);
  });

  it("the level switches mute their own channel only", () => {
    const { shown, port } = makePort();
    const notifier = createNotifier(
      makeDeps(port, { settings: () => ({ master: true, must: false, reminders: false }) }),
    );
    notifier.handleAttentionItem(item("approval.exec"), "added");
    notifier.handleAttentionItem(item("run.error", { agentId: "main" }), "added");
    notifier.handleAttentionItem(item("run.done", { agentId: "main", runId: "r9" }), "added");
    expect(shown).toHaveLength(0);
    // The reply channel rides the master switch alone.
    notifier.handleChatFinal(final({ runId: "r-other" }));
    expect(shown).toHaveLength(1);
  });

  it("a must-handle item notifies with the inbox route and no ack (approvals refuse it)", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.handleAttentionItem(
      item("approval.exec", { id: "approval.exec:ap1", agentId: "main" }),
      "added",
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]?.tag).toBe("attention:approval.exec:ap1");
    expect(shown[0]?.title.length).toBeGreaterThan(0);
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({
      route: "inbox",
      params: { item: "approval.exec:ap1" },
    });
    expect(deps.ack).not.toHaveBeenCalled();
  });

  it("only added items notify; updates and acknowledgements never re-disturb", () => {
    const { shown, port } = makePort();
    const notifier = createNotifier(makeDeps(port));
    for (const reason of ["updated", "acknowledged", "resolved", "removed", "bulk"]) {
      notifier.handleAttentionItem(item("approval.exec"), reason);
    }
    expect(shown).toHaveLength(0);
  });

  it("run.error merges per bot within the window and clears after it", () => {
    const { shown, port } = makePort();
    let now = 1_000_000_000_000;
    const notifier = createNotifier(makeDeps(port, { now: () => now }));
    notifier.handleAttentionItem(
      item("run.error", { id: "run.error:e1", agentId: "main" }),
      "added",
    );
    expect(shown).toHaveLength(1);
    // 9 minutes later, same bot: merged into the first.
    now += RUN_ERROR_MERGE_MS - 60_000;
    notifier.handleAttentionItem(
      item("run.error", { id: "run.error:e2", agentId: "main" }),
      "added",
    );
    expect(shown).toHaveLength(1);
    // Another bot is not merged.
    notifier.handleAttentionItem(
      item("run.error", { id: "run.error:e3", agentId: "writer" }),
      "added",
    );
    expect(shown).toHaveLength(2);
    // Past the window the same bot notifies again.
    now += 2 * 60_000;
    notifier.handleAttentionItem(
      item("run.error", { id: "run.error:e4", agentId: "main" }),
      "added",
    );
    expect(shown).toHaveLength(3);
  });

  it("a run.error click opens the bot page and acks the item", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.handleAttentionItem(
      item("run.error", { id: "run.error:e1", agentId: "main" }),
      "added",
    );
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({ route: "bot", params: { id: "main" } });
    expect(deps.ack).toHaveBeenCalledWith("run.error:e1");
  });

  it("a run.done item swallows its own run's final reply (the §4.5 dedup)", () => {
    const { shown, port } = makePort();
    const notifier = createNotifier(makeDeps(port));
    notifier.handleChatFinal(final()); // a plain short reply notifies
    expect(shown).toHaveLength(1);
    notifier.handleAttentionItem(
      item("run.done", { id: "run.done:r2", agentId: "main", runId: "r2" }),
      "added",
    );
    expect(shown).toHaveLength(2);
    notifier.handleChatFinal(final({ runId: "r2" })); // same run: silent
    expect(shown).toHaveLength(2);
    notifier.handleChatFinal(final({ runId: "r3" })); // another run: notifies
    expect(shown).toHaveLength(3);
  });

  it("a handoff.done click opens the sender's page and acks", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.handleAttentionItem(
      item("handoff.done", {
        id: "handoff.done:h1",
        agentId: "writer",
        runId: "rh1",
        detail: { kind: "handoff.done", handoffId: "h1", fromAgentId: "main", toAgentId: "writer" },
      }),
      "added",
    );
    expect(shown).toHaveLength(1);
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({ route: "bot", params: { id: "main" } });
    expect(deps.ack).toHaveBeenCalledWith("handoff.done:h1");
    // The delegated run's final reply stays silent too.
    notifier.handleChatFinal(final({ runId: "rh1", sessionKey: "agent:writer:main" }));
    expect(shown).toHaveLength(1);
  });

  it("a final assistant reply notifies with a bot-page route; user finals and injected failures do not", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.handleChatFinal(final());
    expect(shown).toHaveLength(1);
    expect(shown[0]?.body).toContain("the answer is 42");
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({ route: "bot", params: { id: "main" } });
    expect(deps.ack).not.toHaveBeenCalled();

    notifier.handleChatFinal(final({ runId: "ru", message: { role: "user", content: "hi" } }));
    notifier.handleChatFinal(
      final({ runId: "inj", message: { role: "assistant", provider: "kaijibot", content: "⚠️" } }),
    );
    expect(shown).toHaveLength(1);
  });

  it("titles follow the locale", async () => {
    const { shown, port } = makePort();
    const notifier = createNotifier(makeDeps(port));
    await i18n.setLocale("en");
    notifier.handleAttentionItem(item("approval.exec"), "added");
    expect(shown[0]?.title).toBe("A command is waiting for your approval");
    await i18n.setLocale("zh-CN");
    notifier.handleAttentionItem(item("approval.plugin"), "added");
    expect(shown[1]?.title).toBe("等你批准一个插件");
    await i18n.setLocale("en");
  });
});

// N5 (.goal/SPEC-needs-you-activity.md §3): a done, error or handoff notification lands on the
// conversation it happened in. The gateway's items carry no session key, but every connection
// sees a run start (`sessions.changed` phase=start with runId and sessionKey), so the notifier
// remembers run → session while the page is open, and the click opens that conversation. A run
// this page never saw start opens the bot's page, as before.
describe("a notice lands on the conversation it happened in (N5)", () => {
  const doneItem = (runId: string) =>
    item("run.done", {
      id: `run.done:${runId}`,
      agentId: "main",
      detail: { kind: "run.done", durationMs: 200_000, runId },
    });

  it("a run.done whose start this page saw opens that run's session, and is acked", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.rememberRun("agent:main:report", "r9");
    notifier.handleAttentionItem(doneItem("r9"), "added");
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({
      route: "bot",
      params: { id: "main", session: "agent:main:report" },
    });
    expect(deps.ack).toHaveBeenCalledWith("run.done:r9");
  });

  it("a run.error is pushed, and opens the conversation that failed", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.rememberRun("agent:main:broken", "r8");
    notifier.handleAttentionItem(
      item("run.error", { id: "run.error:r8", agentId: "main" }),
      "added",
    );
    expect(shown).toHaveLength(1);
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({
      route: "bot",
      params: { id: "main", session: "agent:main:broken" },
    });
    expect(deps.ack).toHaveBeenCalledWith("run.error:r8");
  });

  it("a handoff.done opens the delegated run's conversation when it is known", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.rememberRun("agent:writer:main", "rh1");
    notifier.handleAttentionItem(
      item("handoff.done", {
        id: "handoff.done:h1",
        agentId: "writer",
        runId: "rh1",
        detail: { kind: "handoff.done", handoffId: "h1", fromAgentId: "main", toAgentId: "writer" },
      }),
      "added",
    );
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({
      route: "bot",
      params: { id: "writer", session: "agent:writer:main" },
    });
    expect(deps.ack).toHaveBeenCalledWith("handoff.done:h1");
  });

  it("an item that carries its own sessionKey needs no remembered run", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.handleAttentionItem(
      item("run.done", {
        id: "run.done:r-x",
        agentId: "main",
        sessionKey: "agent:main:own",
        detail: { kind: "run.done", runId: "r-x" },
      }),
      "added",
    );
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({
      route: "bot",
      params: { id: "main", session: "agent:main:own" },
    });
  });

  it("a run this page never saw start opens the bot's page, as before", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    notifier.handleAttentionItem(doneItem("r-unseen"), "added");
    shown[0]?.onclick();
    expect(deps.route).toHaveBeenCalledWith({ route: "bot", params: { id: "main" } });
  });

  it("remembers a bounded number of runs; the newest are kept", () => {
    const { shown, port } = makePort();
    const deps = makeDeps(port);
    const notifier = createNotifier(deps);
    for (let index = 0; index < 600; index += 1) {
      notifier.rememberRun(`agent:main:s${index}`, `r${index}`);
    }
    notifier.handleAttentionItem(doneItem("r0"), "added");
    shown[0]?.onclick();
    // The oldest fell out; the page opens the bot as before.
    expect(deps.route).toHaveBeenCalledWith({ route: "bot", params: { id: "main" } });
  });
});

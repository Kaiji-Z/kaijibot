// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { gatewayEventBus } from "../../gateway/event-bus.ts";
import type { GatewayFrame } from "../../gateway/frames.ts";
import type { GatewayEventFrame } from "../../gateway/gateway.ts";
import { i18n } from "../../i18n/index.ts";
import { browserSettingsStore } from "../../state/settingsStore.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { browserNotifierDeps } from "./install.ts";

// The install seam of spec §4.5: the real event bus feeds the adapter, the real settings store
// supplies the switches, and a stubbed Notification API records what would surface. The
// foreground rule ("not one notification while visible") is proven on this live path.

class FakeNotification {
  static permission = "granted";
  static instances: FakeNotification[] = [];
  private clickHandlers: Array<() => void> = [];
  constructor(
    public title: string,
    public options?: { body?: string; tag?: string },
  ) {
    FakeNotification.instances.push(this);
  }
  addEventListener(type: string, handler: () => void): void {
    if (type === "click") {
      this.clickHandlers.push(handler);
    }
  }
  /** Fires the registered click handlers (what a user click on the notification does). */
  activate(): void {
    for (const handler of this.clickHandlers) {
      handler();
    }
  }
  close(): void {}
}

let uninstall: (() => void) | null = null;

beforeEach(async () => {
  installFakeStorage("localStorage");
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  vi.stubGlobal("Notification", FakeNotification);
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  getGatewayConnection().stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeNotification.instances = [];
});

function showVisibility(value: "visible" | "hidden"): void {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(value);
}

const approvalAdded: GatewayFrame = {
  type: "event",
  event: "attention.changed",
  payload: {
    reason: "added",
    item: {
      id: "approval.exec:live1",
      kind: "approval.exec",
      status: "open",
      agentId: "main",
      createdAtMs: 1,
      updatedAtMs: 1,
      detail: { kind: "approval.exec", approvalId: "ap1", command: "ls" },
    },
  },
};

const replyFinal: GatewayFrame = {
  type: "event",
  event: "chat",
  payload: {
    state: "final",
    runId: "r1",
    sessionKey: "agent:main:main",
    message: { role: "assistant", content: "the answer is 42" },
  },
};

describe("notification install", () => {
  it("not one notification while the page is visible", () => {
    showVisibility("visible");
    const installed = browserNotifierDeps();
    uninstall = installed.install();
    gatewayEventBus.emit(approvalAdded as GatewayEventFrame);
    gatewayEventBus.emit(replyFinal as GatewayEventFrame);
    expect(FakeNotification.instances).toHaveLength(0);
  });

  it("hidden + granted: a needs-you item surfaces through the real bus path", () => {
    showVisibility("hidden");
    const installed = browserNotifierDeps();
    uninstall = installed.install();
    installed.onFrame(approvalAdded);
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.options?.tag).toBe("attention:approval.exec:live1");
  });

  it("hidden + granted: a final reply surfaces with the bot as the title", () => {
    showVisibility("hidden");
    const installed = browserNotifierDeps();
    uninstall = installed.install();
    installed.onFrame(replyFinal);
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.title).toContain("main");
    expect(FakeNotification.instances[0]?.options?.body).toContain("the answer is 42");
  });

  it("a run.done notification swallows the same run's final reply on the live path", () => {
    showVisibility("hidden");
    const installed = browserNotifierDeps();
    uninstall = installed.install();
    installed.onFrame({
      type: "event",
      event: "attention.changed",
      payload: {
        reason: "added",
        item: {
          id: "run.done:r2",
          kind: "run.done",
          status: "open",
          agentId: "main",
          runId: "r2",
          createdAtMs: 1,
          updatedAtMs: 1,
          detail: { kind: "run.done", durationMs: 200_000, preview: "done" },
        },
      },
    });
    installed.onFrame({
      type: "event",
      event: "chat",
      payload: {
        state: "final",
        runId: "r2",
        sessionKey: "agent:main:main",
        message: { role: "assistant", content: "long task finished" },
      },
    });
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.options?.tag).toBe("run.done:run.done:r2");
  });

  it("the master switch in the real settings store mutes the live path", () => {
    showVisibility("hidden");
    const installed = browserNotifierDeps();
    uninstall = installed.install();
    browserSettingsStore.getState().setNotifyEnabled(false);
    installed.onFrame(approvalAdded);
    installed.onFrame(replyFinal);
    expect(FakeNotification.instances).toHaveLength(0);
    browserSettingsStore.getState().setNotifyEnabled(true);
  });

  it("a frame on the gateway event bus reaches the adapter (the connection's emit seam)", () => {
    // The connection's default emit hook is the bus (app/gateway-connection.ts), and the
    // socket → client → bus half of the pipeline is covered by gateway.test.ts plus the live
    // acceptance of T3.2; this pins the bus → adapter → Notification half.
    showVisibility("hidden");
    const installed = browserNotifierDeps();
    uninstall = installed.install();
    gatewayEventBus.emit(approvalAdded as GatewayEventFrame);
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.options?.tag).toBe("attention:approval.exec:live1");
    // The store path is the same one the stores use, so the badge and the notification agree.
    gatewayEventBus.emit(replyFinal as GatewayEventFrame);
    expect(FakeNotification.instances).toHaveLength(2);
  });

  // N5 (.goal/SPEC-needs-you-activity.md §3): the adapter learns run → session from the run
  // start every connection sees, so a later done notification opens that conversation.
  it("a run start seen on the bus is remembered; its done notification opens that conversation", () => {
    showVisibility("hidden");
    const navigate = vi.spyOn(appRouter, "navigate");
    const installed = browserNotifierDeps();
    uninstall = installed.install();
    installed.onFrame({
      type: "event",
      event: "sessions.changed",
      payload: { sessionKey: "agent:main:report", phase: "start", runId: "r9", ts: 1 },
    });
    // Other phases and a start without a run say nothing about any run.
    installed.onFrame({
      type: "event",
      event: "sessions.changed",
      payload: { sessionKey: "agent:main:other", phase: "end", runId: "r8", ts: 2 },
    });
    installed.onFrame({
      type: "event",
      event: "attention.changed",
      payload: {
        reason: "added",
        item: {
          id: "run.done:r9",
          kind: "run.done",
          status: "open",
          agentId: "main",
          createdAtMs: 1,
          updatedAtMs: 1,
          detail: { kind: "run.done", durationMs: 200_000, preview: "done", runId: "r9" },
        },
      },
    });
    expect(FakeNotification.instances).toHaveLength(1);
    FakeNotification.instances[0]?.activate();
    expect(navigate).toHaveBeenCalledWith("bot", { id: "main", session: "agent:main:report" });
  });
});

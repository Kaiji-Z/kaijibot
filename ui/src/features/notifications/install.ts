import { getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import { gatewayEventBus } from "../../gateway/event-bus.ts";
import { asObject, type GatewayFrame } from "../../gateway/frames.ts";
import type { GatewayEventFrame } from "../../gateway/gateway.ts";
import { mapAttentionItem } from "../../rpc/attention.ts";
import { browserSettingsStore } from "../../state/settingsStore.ts";
import { createNotifier, type NotificationPort } from "./notifier.ts";

// The browser wiring of spec §4.5: the real Notification API behind the port, the page's
// visibility as the hidden test, the settings store as the switches, and the router/ack as the
// click behavior. Installed once from main.tsx; the unit tests drive `createNotifier` directly.

/** The Notification API as the port; `undefined` permission means no Notification support. */
export const browserNotificationPort: NotificationPort = {
  permission: () => (typeof Notification === "undefined" ? "unsupported" : Notification.permission),
  show: (notification) => {
    const native = new Notification(notification.title, {
      body: notification.body,
      tag: notification.tag,
    });
    native.addEventListener("click", () => {
      window.focus();
      notification.onclick();
      native.close();
    });
  },
};

export function browserNotifierDeps() {
  const notifier = createNotifier({
    port: browserNotificationPort,
    hidden: () => document.visibilityState === "hidden",
    now: () => Date.now(),
    settings: () => {
      const state = browserSettingsStore.getState();
      return {
        master: state.notifyEnabled,
        must: state.notifyMustHandle,
        reminders: state.notifyReminders,
      };
    },
    route: (target) => {
      appRouter.navigate(target.route, target.params);
    },
    ack: (id) => {
      const connection = getGatewayConnection();
      void connection.request("attention.ack", { id }).catch(() => {
        // A failed ack only leaves the badge on; the notification click itself must not throw.
      });
    },
  });
  const onFrame = (frame: GatewayFrame) => {
    if (frame.event === "attention.changed") {
      const payload = asObject(frame.payload);
      const item = payload ? mapAttentionItem(payload.item) : null;
      const reason = typeof payload?.reason === "string" ? payload.reason : "";
      if (item) {
        notifier.handleAttentionItem(item, reason);
      }
      return;
    }
    if (frame.event === "sessions.changed") {
      // N5: a run starting names its session; the run's later notice opens that conversation.
      const payload = asObject(frame.payload);
      if (
        payload?.phase === "start" &&
        typeof payload.runId === "string" &&
        typeof payload.sessionKey === "string"
      ) {
        notifier.rememberRun(payload.sessionKey, payload.runId);
      }
      return;
    }
    if (frame.event === "chat") {
      const payload = asObject(frame.payload);
      if (payload && payload.state === "final") {
        notifier.handleChatFinal({
          runId: typeof payload.runId === "string" ? payload.runId : undefined,
          sessionKey: typeof payload.sessionKey === "string" ? payload.sessionKey : undefined,
          message: asObject(payload.message) ?? undefined,
        });
      }
    }
  };
  return {
    notifier,
    install: () => {
      // The bus calls handlers with (payload, frame); the adapter wants the whole frame.
      const onBusEvent = (_payload: unknown, frame: GatewayEventFrame) => onFrame(frame);
      const offAttention = gatewayEventBus.on("attention.changed", onBusEvent);
      const offChat = gatewayEventBus.on("chat", onBusEvent);
      const offSessions = gatewayEventBus.on("sessions.changed", onBusEvent);
      return () => {
        offAttention();
        offChat();
        offSessions();
      };
    },
    // Re-exported for the tests: the frame adapter is the piece under test.
    onFrame,
  };
}

/** The notification section's permission row needs the live status; re-read on demand. */
export function notificationPermissionNow(): string {
  return browserNotificationPort.permission();
}

/** The settings page's request button; resolves with the (possibly unchanged) permission. */
export async function requestNotificationPermission(): Promise<string> {
  if (typeof Notification === "undefined") {
    return "unsupported";
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

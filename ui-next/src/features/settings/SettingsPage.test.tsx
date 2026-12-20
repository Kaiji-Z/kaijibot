// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { i18n } from "../../i18n/index.ts";
import { browserSettingsStore } from "../../state/settingsStore.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores } from "../../state/stores.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { SettingsPage } from "./SettingsPage.tsx";

// Spec §5.10, first two sections: appearance (theme + mode, effective at once) and
// notifications (master + two level switches, the browser permission row). The switches write
// through the real settings store, so the persistence is asserted on the storage itself.

class FakeNotification {
  static permission = "default";
  static requested = 0;
  static requestPermission(): Promise<NotificationPermission> {
    FakeNotification.requested += 1;
    FakeNotification.permission = "granted";
    return Promise.resolve("granted");
  }
  onclick: (() => void) | null = null;
  constructor(
    public title: string,
    public options?: { body?: string; tag?: string },
  ) {}
  close(): void {}
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
  const state = browserSettingsStore.getState();
  state.setNotifyEnabled(true);
  state.setNotifyMustHandle(true);
  state.setNotifyReminders(true);
  state.setTheme("ink-jade");
  state.setThemeMode("system");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SettingsPage", () => {
  it("renders the appearance and notification sections with the stored values", () => {
    render(
      <StoresProvider value={createAppStores()}>
        <SettingsPage />
      </StoresProvider>,
    );
    expect(screen.getByTestId("settings-appearance")).toBeDefined();
    expect(screen.getByTestId("settings-notifications")).toBeDefined();
    const master = screen.getByTestId("settings-notify-master") as HTMLButtonElement;
    expect(master.getAttribute("aria-checked")).toBe("true");
    // Without the Notification API the permission row says so and offers no request button.
    expect(screen.getByTestId("settings-notify-permission").textContent).toBe("Not available here");
    expect(screen.queryByTestId("settings-notify-request")).toBeNull();
  });

  it("the master switch gates the level switches and persists", () => {
    render(
      <StoresProvider value={createAppStores()}>
        <SettingsPage />
      </StoresProvider>,
    );
    fireEvent.click(screen.getByTestId("settings-notify-master"));
    const master = screen.getByTestId("settings-notify-master") as HTMLButtonElement;
    expect(master.getAttribute("aria-checked")).toBe("false");
    expect((screen.getByTestId("settings-notify-must") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("settings-notify-reminders") as HTMLButtonElement).disabled).toBe(
      true,
    );
    // Written through to the storage the old app shares (same key, merged object).
    const raw = window.localStorage.getItem("kaijibot.control.settings.v1");
    expect(raw).toContain('"notifyEnabled":false');
  });

  it("a theme pick applies to the document at once", () => {
    render(
      <StoresProvider value={createAppStores()}>
        <SettingsPage />
      </StoresProvider>,
    );
    const paper = screen
      .getAllByRole("radio")
      .find((radio) => radio.textContent === "宣纸 · Rice Paper");
    expect(paper).toBeDefined();
    fireEvent.click(paper as HTMLElement);
    expect(browserSettingsStore.getState().theme).toBe("rice-paper");
    expect(document.documentElement.dataset.theme).toBe("rice-paper");
  });

  it("the permission row asks and reflects the answer", async () => {
    vi.stubGlobal("Notification", FakeNotification);
    render(
      <StoresProvider value={createAppStores()}>
        <SettingsPage />
      </StoresProvider>,
    );
    expect(screen.getByTestId("settings-notify-permission").textContent).toBe("Not asked yet");
    fireEvent.click(screen.getByTestId("settings-notify-request"));
    await waitFor(() => {
      expect(screen.getByTestId("settings-notify-permission").textContent).toBe("Allowed");
    });
    expect(FakeNotification.requested).toBe(1);
    // Once granted the request button goes away.
    expect(screen.queryByTestId("settings-notify-request")).toBeNull();
  });

  it("the level switches persist individually", () => {
    render(
      <StoresProvider value={createAppStores()}>
        <SettingsPage />
      </StoresProvider>,
    );
    fireEvent.click(screen.getByTestId("settings-notify-reminders"));
    expect(browserSettingsStore.getState().notifyReminders).toBe(false);
    fireEvent.click(screen.getByTestId("settings-notify-must"));
    expect(browserSettingsStore.getState().notifyMustHandle).toBe(false);
    const raw = window.localStorage.getItem("kaijibot.control.settings.v1");
    expect(raw).toContain('"notifyReminders":false');
    expect(raw).toContain('"notifyMustHandle":false');
    expect(raw).toContain('"notifyEnabled":true');
  });
});

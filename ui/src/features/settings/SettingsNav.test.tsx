// @vitest-environment-options {"url": "http://127.0.0.1:5174/settings"}
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { ShellContext, type ShellInfo } from "../../app/shell-context.tsx";
import { i18n } from "../../i18n/index.ts";
import { StoresProvider } from "../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../state/stores.ts";
import {
  installFakeLayoutMedia,
  type InstalledFakeLayoutMedia,
} from "../../test-fixtures/fake-match-media.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { SettingsInspector } from "./SettingsInspector.tsx";
import { SettingsNav } from "./SettingsNav.tsx";
import { SettingsPage } from "./SettingsPage.tsx";

// R38 (spec §14.3): the 设置 tab's selector column. Which group is at the top of the page is the
// address's (`?section=`): a row's click scrolls the page there, the page's own scroll moves the
// address and the row of the group at the top lights up. 关于 is the details column's.

let stores: AppStores;
let layoutMedia: InstalledFakeLayoutMedia;
const openInspector = vi.fn();
const shell: ShellInfo = { railManaged: true, openInspector };

const address = () => window.location.pathname + window.location.search;

const pressed = (id: string) =>
  screen.getByTestId(`settings-nav-${id}`).getAttribute("aria-pressed");

/** Where each group's block sits under the header: negative is scrolled past. */
const TOPS: Record<string, number> = {
  "settings-language": -600,
  "settings-appearance": -300,
  "settings-notifications": 40,
  "settings-coordinator": 500,
  "settings-connection": 900,
};

/** A block's box as the page would measure it, its top `top` px under the viewport's origin. */
function rect(top: number): DOMRect {
  return {
    x: 0,
    y: top,
    width: 0,
    height: 100,
    top,
    right: 0,
    bottom: top + 100,
    left: 0,
    toJSON: () => ({}),
  };
}

function mockTops() {
  return vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return rect(TOPS[this.id] ?? 0);
    });
}

/** A jump is remembered for 900 ms, and the page remembers across tests. The clock starts past
 *  any earlier jump and moves only when told to. */
function holdClock() {
  const base = Date.now();
  let offset = 10_000;
  vi.spyOn(Date, "now").mockImplementation(() => base + offset);
  return {
    advance(ms: number) {
      offset += ms;
    },
  };
}

/** The tab as the shell lays it out where the selector column stands. */
function renderTab(url = "/settings") {
  window.history.replaceState(null, "", url);
  return render(
    <ShellContext.Provider value={shell}>
      <StoresProvider value={stores}>
        <SettingsNav />
        <SettingsPage />
        <SettingsInspector />
      </StoresProvider>
    </ShellContext.Provider>,
  );
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  layoutMedia = installFakeLayoutMedia("wide");
  await i18n.setLocale("en");
  openInspector.mockReset();
  stores = createAppStores();
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  layoutMedia.restore();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/settings");
});

const scroll = () =>
  act(async () => {
    window.dispatchEvent(new Event("scroll"));
  });

describe("SettingsNav", () => {
  it("six rows; a row's click puts its group in the address and lights the row up", () => {
    renderTab();
    const names = ["language", "appearance", "notifications", "coordinator", "connection", "about"];
    for (const id of names) {
      expect(pressed(id), id).toBe("false");
    }
    fireEvent.click(screen.getByTestId("settings-nav-notifications"));
    expect(address()).toBe("/settings?section=notifications");
    expect(pressed("notifications")).toBe("true");
    expect(pressed("language")).toBe("false");
  });

  it("the address names the open group before any click", () => {
    renderTab("/settings?section=connection");
    expect(pressed("connection")).toBe("true");
    expect(pressed("about")).toBe("false");
  });

  it("the page's own scroll moves the address, and the row follows", async () => {
    holdClock();
    mockTops();
    renderTab();
    expect(address()).toBe("/settings");
    // Notifications is the last group whose top has passed the header.
    await scroll();
    expect(address()).toBe("/settings?section=notifications");
    expect(pressed("notifications")).toBe("true");
  });

  it("while a jump is under way the groups passing by do not each take the address", async () => {
    const clock = holdClock();
    mockTops();
    renderTab();
    fireEvent.click(screen.getByTestId("settings-nav-coordinator"));
    expect(address()).toBe("/settings?section=coordinator");
    await scroll();
    expect(address()).toBe("/settings?section=coordinator");
    clock.advance(1000);
    await scroll();
    expect(address()).toBe("/settings?section=notifications");
    expect(pressed("notifications")).toBe("true");
  });

  it("关于 is the details column's where the selector stands; its row opens that column", () => {
    renderTab();
    expect(document.getElementById("settings-about")).toBeTruthy();
    expect(
      screen.getByTestId("inspector-settings").contains(screen.getByTestId("settings-about")),
    ).toBe(true);
    // Not on the page: the block with that id belongs to the details column alone.
    expect(screen.getByTestId("page-settings").contains(screen.getByTestId("settings-about"))).toBe(
      false,
    );
    expect(openInspector).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("settings-nav-about"));
    expect(address()).toBe("/settings?section=about");
    expect(openInspector).toHaveBeenCalledTimes(1);
    // A group on the page does not reach for the details column.
    fireEvent.click(screen.getByTestId("settings-nav-language"));
    expect(address()).toBe("/settings?section=language");
    expect(openInspector).toHaveBeenCalledTimes(1);
  });

  it("the details column's 关于 is not a group the page's scroll can land on", async () => {
    // Its block has no place on the page; left unmeasured it would read as "at the top".
    const clock = holdClock();
    renderTab("/settings?section=coordinator");
    // The address moved the page to that group; let that jump settle before the page scrolls on.
    clock.advance(1000);
    // Every block at the origin: the last group on the page is the one "at the top".
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return rect(0);
      },
    );
    await scroll();
    expect(address()).toBe("/settings?section=connection");
  });

  it("where the page keeps 关于 for itself (the phone), its row does not open a column", () => {
    layoutMedia.set("phone");
    window.history.replaceState(null, "", "/settings");
    render(
      <ShellContext.Provider value={shell}>
        <StoresProvider value={stores}>
          {/* No selector column and no details column on the phone; the nav is here for its logic. */}
          <SettingsNav />
          <SettingsPage />
        </StoresProvider>
      </ShellContext.Provider>,
    );
    expect(screen.getByTestId("page-settings").contains(screen.getByTestId("settings-about"))).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId("settings-nav-about"));
    expect(address()).toBe("/settings?section=about");
    expect(openInspector).not.toHaveBeenCalled();
  });
});

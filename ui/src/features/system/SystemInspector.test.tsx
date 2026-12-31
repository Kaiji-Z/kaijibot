// @vitest-environment-options {"url": "http://127.0.0.1:5174/system"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { METHOD_NOTES } from "../../gateway/method-notes.ts";
import { i18n } from "../../i18n/index.ts";
import { SystemRig } from "../../test-fixtures/system-rig.tsx";
import { ConsoleSection } from "./console/ConsoleSection.tsx";
import { SystemInspector } from "./SystemInspector.tsx";

// R38 (spec §14.3): the 系统 tab's details column — what the open section is for and the gateway
// methods its screens call, each one a button into the console with its name in the address; the
// console picks that method once and drops the parameter.

let rig: SystemRig | null = null;

const address = () => window.location.pathname + window.location.search;

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  rig?.stop();
  rig = null;
  window.history.replaceState(null, "", "/system");
});

describe("SystemInspector", () => {
  it("with no section open it is the table of contents: six groups, their sections", () => {
    window.history.replaceState(null, "", "/system");
    render(<SystemInspector />);
    const inspector = screen.getByTestId("inspector-system");
    const groups = inspector.querySelectorAll(".inspector__subtitle");
    expect(Array.from(groups).map((group) => group.textContent)).toEqual([
      "Everyday",
      "Automation",
      "Setup & maintenance",
      "Access & security",
      "Diagnostics",
      // 配置 and 控制台 since 2027-01-01 (the 系统 page review): the developer pages, last.
      "Advanced",
    ]);
    expect(inspector.querySelectorAll(".inspector__list li")).toHaveLength(25);
    expect(inspector.textContent).toContain("Pick a section on the left.");
    expect(screen.queryByTestId("inspector-system-desc")).toBeNull();
  });

  it("an open section says what it is for, and offers the methods its screens call", () => {
    window.history.replaceState(null, "", "/system?section=config");
    render(<SystemInspector />);
    expect(screen.getByTestId("inspector-system").getAttribute("data-section")).toBe("config");
    expect(screen.getByTestId("inspector-system-desc").textContent).toContain("kaijibot.json");
    // What the config screens really call; a dangerous one says so.
    expect(
      screen.getByTestId("inspector-method-config.get").getAttribute("data-danger"),
    ).toBeNull();
    const set = screen.getByTestId("inspector-method-config.set");
    expect(set.getAttribute("data-danger")).toBe("true");
    expect(set.textContent).toContain("config.set");
    expect(set.textContent).toContain("Changes things");
    expect(set.textContent).toContain("Writes the whole config file");
    expect(screen.getByTestId("inspector-method-update.run")).toBeTruthy();
    expect(screen.queryByTestId("inspector-method-agents.delete")).toBeNull();
    expect(screen.getByTestId("inspector-system-console")).toBeTruthy();
  });

  it("a method's button puts the console in the address with the method's name", () => {
    window.history.replaceState(null, "", "/system?section=config");
    render(<SystemInspector />);
    fireEvent.click(screen.getByTestId("inspector-method-config.get"));
    expect(address()).toBe("/system?section=console&method=config.get");
    // The details column follows: the console's own.
    expect(screen.getByTestId("inspector-system").getAttribute("data-section")).toBe("console");
  });

  it("a section's details have a way to the console without a method", () => {
    window.history.replaceState(null, "", "/system?section=config");
    render(<SystemInspector />);
    fireEvent.click(screen.getByTestId("inspector-system-console"));
    expect(address()).toBe("/system?section=console");
  });

  it("the console's own details: every method goes there directly", () => {
    window.history.replaceState(null, "", "/system?section=console");
    render(<SystemInspector />);
    const inspector = screen.getByTestId("inspector-system");
    expect(inspector.getAttribute("data-section")).toBe("console");
    expect(inspector.textContent).toContain("Every gateway method can be called here directly.");
    expect(screen.queryByTestId("inspector-system-console")).toBeNull();
    expect(inspector.querySelectorAll("[data-testid^='inspector-method-']")).toHaveLength(0);
  });

  it("a section this build does not have is the table of contents again", () => {
    window.history.replaceState(null, "", "/system?section=nope");
    render(<SystemInspector />);
    expect(screen.getByTestId("inspector-system").getAttribute("data-section")).toBeNull();
    expect(screen.getByTestId("inspector-system").querySelectorAll("li")).toHaveLength(25);
  });

  it("the methods a section calls sit folded behind a developer's disclosure", () => {
    // 2027-01-01, the 系统 page review: 「相关方法」 — config.get, config.set, cron.add — stood
    // open in the details column beside every page, for whoever came to check a version.
    window.history.replaceState(null, "", "/system?section=cron");
    render(<SystemInspector />);
    const fold = screen.getByTestId("inspector-system-methods");
    expect(fold.tagName).toBe("DETAILS");
    expect(fold.hasAttribute("open")).toBe(false);
    expect(screen.getByTestId("inspector-system-methods-summary").textContent).toBe(
      i18n.t("insp.systemMethodsFold"),
    );
    // The buttons are there, one tap in.
    expect(screen.getByTestId("inspector-method-cron.list")).toBeTruthy();
    fireEvent.click(screen.getByTestId("inspector-system-methods-summary"));
    expect(fold.hasAttribute("open")).toBe(true);
  });
});

describe("from a section's details to the console", () => {
  it("the console picks the method the address names, prefills its example, then drops the name", async () => {
    rig = await SystemRig.start({}, { methods: ["health", "config.set", "agents.list"] });
    window.history.replaceState(null, "", "/system?section=config");
    render(
      <>
        <SystemInspector />
        <ConsoleSection />
      </>,
    );
    await rig.settle();
    expect(screen.getByTestId("inspector-method-config.set")).toBeTruthy();
    // The console waits for a pick.
    expect(screen.queryByTestId("console-selected")).toBeNull();

    fireEvent.click(screen.getByTestId("inspector-method-config.set"));
    await waitFor(() => {
      expect(screen.getByTestId("console-selected").textContent).toBe("config.set");
    });
    expect((screen.getByTestId("console-params") as HTMLTextAreaElement).value).toBe(
      METHOD_NOTES["config.set"]?.exampleParams,
    );
    expect(screen.getByTestId("console-note").textContent).toContain(
      "Writes the whole config file",
    );
    // Picked once: the name is out of the address, so a refresh does not pick it again.
    expect(address()).toBe("/system?section=console");
    // Nothing was called by the picking itself.
    expect(rig.sentMethods()).not.toContain("config.set");
  });

  it("a name that came with the address is picked the same way", async () => {
    rig = await SystemRig.start({}, { methods: ["health", "gateway.stop", "agents.list"] });
    window.history.replaceState(null, "", "/system?section=console&method=gateway.stop");
    render(<ConsoleSection />);
    await rig.settle();
    expect(screen.getByTestId("console-selected").textContent).toBe("gateway.stop");
    expect(screen.getByTestId("console-note").textContent).toContain("Stops the gateway");
    expect(address()).toBe("/system?section=console");
    expect(rig.sentMethods()).not.toContain("gateway.stop");
  });
});

// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=security"}
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { SecuritySection } from "./SecuritySection.tsx";

// P1 (.goal/SPEC-needs-you-activity.md §3 阶段一): the two command-permission modes are presets
// over the existing exec-approval keys. The cards read as the preset the policy file holds, a
// pick asks for the confirm right away and writes that preset's keys through the same
// exec.approvals.set, a file matching neither preset reads as 自定义 and is left alone, the four
// selects stay under the 高级 fold, and a kaijibot.json stricter than the written mode is
// explained under the cards.

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

const FULL_PRESET = { security: "full", ask: "off", askFallback: "full", autoAllowSkills: false };
const ASK_PRESET = { security: "full", ask: "always", askFallback: "deny", autoAllowSkills: false };

async function startSection(
  file: Record<string, unknown>,
  resolvedConfig: Record<string, unknown> = {},
): Promise<void> {
  const responders: Record<string, Responder> = {
    "exec.approvals.get": () => ({ path: "/approvals.json", exists: true, hash: "ha1", file }),
    "exec.approvals.set": (params) => ({
      path: "/approvals.json",
      exists: true,
      hash: "ha2",
      file: params?.file,
    }),
    "config.get": () => ({ exists: true, valid: true, hash: "hc1", resolved: resolvedConfig }),
  };
  rig = await SystemRig.start(responders);
  render(<SecuritySection />);
  await rig.settle();
}

const radio = (mode: "full" | "ask"): HTMLInputElement =>
  screen.getByTestId(`security-mode-${mode}`) as HTMLInputElement;

const lastSetParams = () =>
  rig.frames("exec.approvals.set").at(-1)?.params as {
    file: { defaults: Record<string, unknown>; agents?: Record<string, unknown> };
    baseHash: string;
  };

/** Picks a card and confirms: the confirm must come up on the pick, and nothing is sent before
 *  the 确认. */
async function pickAndConfirm(mode: "full" | "ask"): Promise<void> {
  fireEvent.click(radio(mode));
  await waitFor(() => {
    expect(screen.getByTestId("security-confirm")).toBeDefined();
  });
  expect(rig.sentMethods()).not.toContain("exec.approvals.set");
  fireEvent.click(screen.getByTestId("security-save-yes"));
  await waitFor(async () => {
    await rig.answerAll();
    expect(rig.sentMethods()).toContain("exec.approvals.set");
  });
}

describe("SecuritySection permission modes", () => {
  it("reads the full-access preset as 完全访问", async () => {
    await startSection({ defaults: FULL_PRESET, agents: {} });
    expect(radio("full").checked).toBe(true);
    expect(radio("ask").checked).toBe(false);
    expect(screen.queryByTestId("security-mode-custom")).toBeNull();
    // The permissions file is named for what it is; its whole path sits folded under the name
    // (2027-01-01, the 系统 page review).
    expect(
      within(screen.getByTestId("security-card")).getByTestId("file-path-summary").textContent,
    ).toBe(i18n.t("security.file", { name: "approvals.json" }));
  });

  it("reads the ask preset as 请求批准", async () => {
    await startSection({ defaults: ASK_PRESET, agents: {} });
    expect(radio("ask").checked).toBe(true);
    expect(radio("full").checked).toBe(false);
    expect(screen.queryByTestId("security-mode-custom")).toBeNull();
  });

  it("picks 完全访问: asks nothing and writes ask=off behind the confirm, security untouched", async () => {
    const agents = { main: { ask: "always" } };
    await startSection({ defaults: ASK_PRESET, agents });
    await pickAndConfirm("full");
    const params = lastSetParams();
    expect(params.file.defaults.ask).toBe("off");
    expect(params.file.defaults.security).toBe("full");
    expect(params.file.agents).toEqual(agents);
    expect(params.baseHash).toBe("ha1");
  });

  it("picks 请求批准: writes ask=always and askFallback=deny behind the confirm", async () => {
    await startSection({ defaults: FULL_PRESET, agents: {} });
    await pickAndConfirm("ask");
    const params = lastSetParams();
    expect(params.file.defaults.ask).toBe("always");
    expect(params.file.defaults.askFallback).toBe("deny");
    expect(params.file.defaults.security).toBe("full");
    expect(params.baseHash).toBe("ha1");
  });

  it("names the mode in the confirm and writes nothing on 取消", async () => {
    await startSection({ defaults: FULL_PRESET, agents: {} });
    fireEvent.click(radio("ask"));
    await waitFor(() => {
      expect(screen.getByTestId("security-confirm").textContent).toContain(
        i18n.t("security.mode.ask"),
      );
    });
    fireEvent.click(screen.getByText(i18n.t("ops.confirmNo")));
    await rig.settle();
    expect(rig.sentMethods()).not.toContain("exec.approvals.set");
    // The pick stays in the form as an unsaved change; the Save button is the way back.
    expect(radio("ask").checked).toBe(true);
    expect((screen.getByTestId("security-save") as HTMLButtonElement).disabled).toBe(false);
  });

  it("reads a configuration matching neither preset as 自定义 and leaves it alone", async () => {
    await startSection({
      defaults: {
        security: "allowlist",
        ask: "on-miss",
        askFallback: "full",
        autoAllowSkills: true,
      },
      agents: {},
    });
    const custom = screen.getByTestId("security-mode-custom");
    expect(custom.textContent).toContain(i18n.t("security.mode.custom"));
    expect(radio("full").checked).toBe(false);
    expect(radio("ask").checked).toBe(false);
    expect(rig.sentMethods()).not.toContain("exec.approvals.set");
    expect((screen.getByTestId("security-select") as HTMLSelectElement).value).toBe("allowlist");
    expect((screen.getByTestId("security-ask-select") as HTMLSelectElement).value).toBe("on-miss");
    expect((screen.getByTestId("security-fallback-select") as HTMLSelectElement).value).toBe(
      "full",
    );
    expect((screen.getByTestId("security-auto-skills") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId("security-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("reads an edit under 高级 as 自定义 before it is saved", async () => {
    await startSection({ defaults: FULL_PRESET, agents: {} });
    fireEvent.change(screen.getByTestId("security-ask-select"), { target: { value: "on-miss" } });
    await waitFor(() => {
      expect(screen.getByTestId("security-mode-custom")).toBeDefined();
    });
    expect(radio("full").checked).toBe(false);
  });

  it("keeps the four selects under the 高级 fold", async () => {
    await startSection({ defaults: FULL_PRESET, agents: {} });
    const advanced = screen.getByTestId("security-advanced") as HTMLDetailsElement;
    for (const id of [
      "security-select",
      "security-ask-select",
      "security-fallback-select",
      "security-auto-skills",
    ]) {
      expect(advanced.contains(screen.getByTestId(id))).toBe(true);
    }
  });

  it("explains when kaijibot.json is stricter than the written mode", async () => {
    // The file never asks; kaijibot.json asks every time. With the file's fallback at deny the
    // effective mode is 请求批准, and the note names it.
    await startSection(
      { defaults: { ...FULL_PRESET, askFallback: "deny" }, agents: {} },
      { tools: { exec: { ask: "always" } } },
    );
    const note = screen.getByTestId("security-mode-note");
    expect(note.textContent).toContain(i18n.t("security.mode.ask"));
    expect(note.textContent).toContain("kaijibot.json");
  });

  it("lists the effective values when the stricter result matches no mode", async () => {
    // The file never asks and falls back to full; kaijibot.json asks every time. What applies
    // is "asks, but runs unanswered after the timeout" — not 请求批准, which would not run it.
    await startSection(
      { defaults: FULL_PRESET, agents: {} },
      { tools: { exec: { ask: "always" } } },
    );
    const note = screen.getByTestId("security-mode-note").textContent ?? "";
    expect(note).toContain(i18n.t("security.askOpt.always"));
    expect(note).toContain(i18n.t("security.opt.full"));
    expect(note).not.toContain(i18n.t("security.mode.ask"));
  });

  it("explains an allowlist in kaijibot.json on top of 完全访问", async () => {
    await startSection(
      { defaults: FULL_PRESET, agents: {} },
      { tools: { exec: { security: "allowlist" } } },
    );
    const note = screen.getByTestId("security-mode-note").textContent ?? "";
    expect(note).toContain(i18n.t("security.opt.allowlist"));
    expect(note).toContain(i18n.t("security.askOpt.off"));
  });

  it("shows no note when the two configs agree", async () => {
    await startSection(
      { defaults: FULL_PRESET, agents: {} },
      { tools: { exec: { ask: "off", security: "full" } } },
    );
    expect(screen.queryByTestId("security-mode-note")).toBeNull();
  });

  it("shows no note while kaijibot.json is unknown", async () => {
    // No config.get responder: the lookup never answers and the cards stand on their own.
    rig = await SystemRig.start({
      "exec.approvals.get": () => ({
        path: "/approvals.json",
        exists: true,
        hash: "ha1",
        file: { defaults: FULL_PRESET, agents: {} },
      }),
    });
    render(<SecuritySection />);
    await rig.settle();
    expect(radio("full").checked).toBe(true);
    expect(screen.queryByTestId("security-mode-note")).toBeNull();
  });
});

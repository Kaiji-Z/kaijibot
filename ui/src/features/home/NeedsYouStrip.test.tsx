// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { i18n } from "../../i18n/index.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { installFakeWebSocket } from "../../test-fixtures/fake-websocket.ts";
import { NeedsYouStrip } from "./HomePage.tsx";

// Spec 5.4: the strip only exists while something is open, shows the count, and carries the
// first open card inline (must-handle first) so the action happens where you already are.

function item(
  id: string,
  kind: AttentionItem["kind"],
  detail: Record<string, unknown> = {},
): AttentionItem {
  return {
    id,
    kind,
    status: "open",
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    detail,
  };
}

beforeEach(async () => {
  installFakeStorage("localStorage");
  installFakeWebSocket();
  configureGatewayConnection("ws://127.0.0.1:5174/ws");
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  getGatewayConnection().stop();
  vi.restoreAllMocks();
});

describe("NeedsYouStrip", () => {
  it("renders nothing when nothing is open", () => {
    const { container } = render(
      <NeedsYouStrip items={[{ ...item("a", "run.error"), status: "acknowledged" }]} />,
    );
    expect(container.querySelector(".home-strip--needs-you")).toBeNull();
  });

  it("shows the open count and the first must-handle card with its actions", () => {
    render(
      <NeedsYouStrip
        items={[
          item("run.error:r1", "run.error", { errorMessage: "boom" }),
          item("approval.exec:ap1", "approval.exec", {
            approvalId: "ap1",
            command: "rm -rf dist",
          }),
        ]}
      />,
    );
    // N1: the count is the decisions waiting — the failed run beside the approval is not in it.
    expect(screen.getByTestId("home-needs-you-count").textContent).toContain("1");
    expect(screen.getByTestId("attention-card").dataset.kind).toBe("approval.exec");
    expect(screen.getByTestId("attention-allow-once")).toBeDefined();
    expect(screen.getByText("rm -rf dist")).toBeDefined();
  });

  // N1 (.goal/SPEC-needs-you-activity.md §3): only failed runs and nothing to decide — the
  // line says how many failed and carries the first one; a completion notice is not a reason
  // for the strip at all.
  it("only errors: the line says how many failed and carries the first error", () => {
    render(
      <NeedsYouStrip
        items={[
          item("run.error:r1", "run.error", { errorMessage: "first boom" }),
          item("run.error:r2", "run.error", { errorMessage: "second boom" }),
        ]}
      />,
    );
    expect(screen.getByTestId("home-needs-you-count").textContent).toBe(
      i18n.t("home.errorsStrip", { count: "2" }),
    );
    expect(screen.getByTestId("attention-card").dataset.kind).toBe("run.error");
    expect(screen.getByText("first boom")).toBeDefined();
  });

  it("a completion notice alone shows no strip", () => {
    const { container } = render(
      <NeedsYouStrip items={[item("run.done:d1", "run.done", { preview: "done" })]} />,
    );
    expect(container.querySelector(".home-strip--needs-you")).toBeNull();
  });
});

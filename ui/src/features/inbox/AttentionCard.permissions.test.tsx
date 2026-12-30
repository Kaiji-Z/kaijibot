// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { i18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/attention.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { installFakeWebSocket } from "../../test-fixtures/fake-websocket.ts";
import { AttentionCard } from "./AttentionCard.tsx";

// P1 (.goal/SPEC-needs-you-activity.md §3 阶段一): under 请求批准 the gateway rejects
// allow-always (exec.approval.resolve → APPROVAL_ALLOW_ALWAYS_UNAVAILABLE), so the card must
// not draw that button. The card asks the gateway what the request allows
// (exec.approval.get → allowedDecisions) instead of guessing from the policy; an unknown or
// failing lookup keeps today's three buttons.

type RequestLog = Array<{ method: string; params: unknown }>;

const approvalItem: AttentionItem = {
  id: "approval.exec:ap1",
  kind: "approval.exec",
  status: "open",
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  detail: { kind: "approval.exec", approvalId: "ap1", command: "rm -rf dist" },
};

/** Answers exec.approval.get with `approval` (or rejects when it throws); the rest resolve. */
function requestAnswering(log: RequestLog, approval: () => unknown): GatewayRequest {
  const fn = (method: string, params?: unknown) => {
    log.push({ method, params });
    if (method === "exec.approval.get") {
      return Promise.resolve().then(() => approval());
    }
    return Promise.resolve({ ok: true });
  };
  return fn as GatewayRequest;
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

describe("AttentionCard under 请求批准", () => {
  it("asks the gateway what the request allows, by approval id", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={approvalItem}
        request={requestAnswering(log, () => ({
          id: "ap1",
          allowedDecisions: ["allow-once", "allow-always", "deny"],
          expiresAtMs: Date.now() + 1_000_000,
        }))}
      />,
    );
    await waitFor(() => {
      expect(log).toContainEqual({ method: "exec.approval.get", params: { id: "ap1" } });
    });
  });

  it("drops 总是允许 when the request allows only allow-once and deny", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={approvalItem}
        request={requestAnswering(log, () => ({
          id: "ap1",
          allowedDecisions: ["allow-once", "deny"],
          expiresAtMs: Date.now() + 1_000_000,
        }))}
      />,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("attention-allow-always")).toBeNull();
    });
    expect(screen.getByTestId("attention-allow-once")).toBeDefined();
    expect(screen.getByTestId("attention-deny")).toBeDefined();
    expect(screen.queryByTestId("attention-error")).toBeNull();
  });

  it("keeps 总是允许 when the request allows it", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={approvalItem}
        request={requestAnswering(log, () => ({
          id: "ap1",
          allowedDecisions: ["allow-once", "allow-always", "deny"],
        }))}
      />,
    );
    await waitFor(() => {
      expect(log).toContainEqual({ method: "exec.approval.get", params: { id: "ap1" } });
    });
    // Let the lookup's render land before judging the button.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByTestId("attention-allow-always")).toBeDefined();
    expect(screen.getByTestId("attention-allow-once")).toBeDefined();
    expect(screen.getByTestId("attention-deny")).toBeDefined();
  });

  it("keeps the three buttons when the lookup fails", async () => {
    const log: RequestLog = [];
    const failing = (): unknown => {
      throw new Error("gateway exploded");
    };
    render(<AttentionCard item={approvalItem} request={requestAnswering(log, failing)} />);
    await waitFor(() => {
      expect(log.some((entry) => entry.method === "exec.approval.get")).toBe(true);
    });
    // The lookup is not an action: its failure must not show as the card's error line, and the
    // buttons stay so the user can still decide.
    await waitFor(() => {
      expect(screen.queryByTestId("attention-error")).toBeNull();
    });
    expect(screen.getByTestId("attention-allow-always")).toBeDefined();
  });

  it("does not look up a resolved item or another kind", async () => {
    const log: RequestLog = [];
    render(
      <>
        <AttentionCard
          item={{ ...approvalItem, status: "resolved" }}
          request={requestAnswering(log, () => ({ id: "ap1", allowedDecisions: [] }))}
        />
        <AttentionCard
          item={{
            ...approvalItem,
            id: "run.error:r1",
            kind: "run.error",
            detail: { errorMessage: "boom" },
          }}
          request={requestAnswering(log, () => ({ id: "ap1", allowedDecisions: [] }))}
        />
      </>,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(log.filter((entry) => entry.method === "exec.approval.get")).toEqual([]);
  });
});

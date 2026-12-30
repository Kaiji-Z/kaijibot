// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { AttentionItem, AttentionKind } from "../../domain/types.ts";
import { i18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/attention.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { installFakeWebSocket } from "../../test-fixtures/fake-websocket.ts";
import { AttentionCard } from "./AttentionCard.tsx";

// N1 (.goal/SPEC-needs-you-activity.md §3): a completion notice carries 「知道了」, which
// confirms it; a failed run keeps its own wording for the same call.

type RequestLog = Array<{ method: string; params: unknown }>;

function item(kind: AttentionKind, over: Partial<AttentionItem> = {}): AttentionItem {
  return {
    id: `${kind}:test`,
    kind,
    status: "open",
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    detail: {},
    ...over,
  };
}

function makeRequest(log: RequestLog): GatewayRequest {
  const fn = (method: string, params?: unknown) => {
    log.push({ method, params });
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

describe("completion notices carry 知道了 (N1)", () => {
  it("run.done: 知道了 confirms the notice", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={item("run.done", {
          id: "run.done:r2",
          detail: { kind: "run.done", durationMs: 200_000, preview: "done" },
        })}
        request={makeRequest(log)}
      />,
    );
    const ack = screen.getByTestId("attention-ack");
    expect(ack.textContent).toBe(i18n.t("card.gotIt"));
    fireEvent.click(ack);
    await waitFor(() => {
      expect(log).toContainEqual({ method: "attention.ack", params: { id: "run.done:r2" } });
    });
  });

  it("handoff.done keeps both ways in and adds 知道了", () => {
    render(
      <AttentionCard
        item={item("handoff.done", {
          id: "handoff.done:h1",
          detail: { kind: "handoff.done", fromAgentId: "main", toAgentId: "writer" },
        })}
        request={makeRequest([])}
      />,
    );
    expect(screen.getByTestId("attention-view-result")).toBeDefined();
    expect(screen.getByTestId("attention-back-to-sender")).toBeDefined();
    expect(screen.getByTestId("attention-ack").textContent).toBe(i18n.t("card.gotIt"));
  });

  it("a failed run's button still reads the notice wording", () => {
    render(
      <AttentionCard
        item={item("run.error", { detail: { errorMessage: "boom" } })}
        request={makeRequest([])}
      />,
    );
    expect(screen.getByTestId("attention-ack").textContent).toBe(i18n.t("card.ack"));
    expect(screen.getByTestId("attention-ack").textContent).not.toBe(i18n.t("card.gotIt"));
  });
});

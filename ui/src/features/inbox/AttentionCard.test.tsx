// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import { appRouter } from "../../app/router.ts";
import type { AttentionItem, AttentionKind } from "../../domain/types.ts";
import { i18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/attention.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { installFakeWebSocket } from "../../test-fixtures/fake-websocket.ts";
import { AttentionCard } from "./AttentionCard.tsx";

// Spec §5.5 action table: every kind calls its own method with the gateway's param shape, a
// failing action keeps the card in place with the error inline, and run.done acks on open.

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

function makeRequest(log: RequestLog, failOn?: string): GatewayRequest {
  const fn = (method: string, params?: unknown) => {
    log.push({ method, params });
    if (method === failOn) {
      return Promise.reject(new Error("gateway exploded"));
    }
    return Promise.resolve({ ok: true });
  };
  // The generic request signature is structural; the canned payload is opaque to callers.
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

describe("AttentionCard actions", () => {
  it("approval.exec resolves allow-once / deny / allow-always on the exec method", async () => {
    const log: RequestLog = [];
    const request = makeRequest(log);
    render(
      <AttentionCard
        item={item("approval.exec", {
          id: "approval.exec:ap1",
          detail: { kind: "approval.exec", approvalId: "ap1", command: "rm -rf dist" },
        })}
        request={request}
      />,
    );
    // One click at a time: while an action is in flight the card's buttons are disabled
    // (the busy gate), so the test awaits each call before firing the next.
    fireEvent.click(screen.getByTestId("attention-allow-once"));
    await waitFor(() => {
      expect(log).toContainEqual({
        method: "exec.approval.resolve",
        params: { id: "ap1", decision: "allow-once" },
      });
    });
    await waitFor(() => {
      expect((screen.getByTestId("attention-deny") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("attention-deny"));
    await waitFor(() => {
      expect(log).toContainEqual({
        method: "exec.approval.resolve",
        params: { id: "ap1", decision: "deny" },
      });
    });
    await waitFor(() => {
      expect((screen.getByTestId("attention-allow-always") as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
    fireEvent.click(screen.getByTestId("attention-allow-always"));
    await waitFor(() => {
      expect(log).toContainEqual({
        method: "exec.approval.resolve",
        params: { id: "ap1", decision: "allow-always" },
      });
    });
  });

  it("approval.plugin resolves on the plugin method", async () => {
    const log: RequestLog = [];
    const request = makeRequest(log);
    render(
      <AttentionCard
        item={item("approval.plugin", {
          id: "approval.plugin:plugin:u1",
          detail: { kind: "approval.plugin", approvalId: "plugin:u1", pluginId: "p1" },
        })}
        request={request}
      />,
    );
    fireEvent.click(screen.getByTestId("attention-allow"));
    await waitFor(() => {
      expect(log[0]).toEqual({
        method: "plugin.approval.resolve",
        params: { id: "plugin:u1", decision: "allow-once" },
      });
    });
    await waitFor(() => {
      expect((screen.getByTestId("attention-reject") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("attention-reject"));
    await waitFor(() => {
      expect(log[1]).toEqual({
        method: "plugin.approval.resolve",
        params: { id: "plugin:u1", decision: "deny" },
      });
    });
    expect(log.every((entry) => entry.method === "plugin.approval.resolve")).toBe(true);
  });

  it("pairing approves and rejects on the device or node method by source", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={item("pairing", {
          id: "pairing:device:rq1",
          detail: { kind: "pairing", requestId: "rq1", source: "device", displayName: "phone" },
        })}
        request={makeRequest(log)}
      />,
    );
    fireEvent.click(screen.getByTestId("attention-approve"));
    await waitFor(() => {
      expect(log).toContainEqual({ method: "device.pair.approve", params: { requestId: "rq1" } });
    });
    cleanup();

    const log2: RequestLog = [];
    render(
      <AttentionCard
        item={item("pairing", {
          id: "pairing:node:rq2",
          detail: { kind: "pairing", requestId: "rq2", source: "node" },
        })}
        request={makeRequest(log2)}
      />,
    );
    fireEvent.click(screen.getByTestId("attention-approve"));
    await waitFor(() => {
      expect(log2).toContainEqual({ method: "node.pair.approve", params: { requestId: "rq2" } });
    });
    expect(log2.every((entry) => entry.method.startsWith("node."))).toBe(true);
  });

  it("run.error navigates to the bot page and acks by item id", async () => {
    const navigate = vi.spyOn(appRouter, "navigate").mockImplementation(() => {});
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={item("run.error", {
          id: "run.error:r1",
          agentId: "main",
          detail: { kind: "run.error", errorMessage: "boom" },
        })}
        request={makeRequest(log)}
      />,
    );
    fireEvent.click(screen.getByTestId("attention-view"));
    expect(navigate).toHaveBeenCalledWith("bot", { id: "main" });
    // The view click holds the busy gate for a tick; wait for the button to re-enable before
    // clicking again, or the second click is swallowed.
    await waitFor(() => {
      expect((screen.getByTestId("attention-ack") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("attention-ack"));
    await waitFor(() => {
      expect(log).toContainEqual({ method: "attention.ack", params: { id: "run.error:r1" } });
    });
    navigate.mockRestore();
  });

  it("run.done acks itself when viewed", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={item("run.done", {
          id: "run.done:r2",
          agentId: "writer",
          detail: { kind: "run.done", durationMs: 200_000, preview: "done" },
        })}
        request={makeRequest(log)}
      />,
    );
    fireEvent.click(screen.getByTestId("attention-view"));
    await waitFor(() => {
      expect(log).toContainEqual({ method: "attention.ack", params: { id: "run.done:r2" } });
    });
  });

  it("a failing action keeps the card open and shows the error inline", async () => {
    const log: RequestLog = [];
    const request = makeRequest(log, "exec.approval.resolve");
    render(
      <AttentionCard
        item={item("approval.exec", {
          id: "approval.exec:ap2",
          detail: { kind: "approval.exec", approvalId: "ap2", command: "ls" },
        })}
        request={request}
      />,
    );
    fireEvent.click(screen.getByTestId("attention-allow-once"));
    await waitFor(() => {
      expect(screen.getByTestId("attention-error").textContent).toContain("gateway exploded");
    });
    // The card is still in the document with its actions enabled again (nothing moved).
    expect(screen.getByTestId("attention-card").dataset.kind).toBe("approval.exec");
    expect((screen.getByTestId("attention-allow-once") as HTMLButtonElement).disabled).toBe(false);
  });
});

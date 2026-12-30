// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

// N2 (.goal/SPEC-needs-you-activity.md §3): the card's lines — the type word with 「已等 X」
// that moves every minute and reads in days past a day, why it stopped (the question card
// says it wants a choice), the content once, and what happens at the deadline by the setting
// that actually applies (the stricter of the policy file and kaijibot.json's tools.exec).
describe("AttentionCard lines (N2)", () => {
  const T0 = new Date("2026-12-31T12:00:30Z").getTime();

  /** Answers the policy lookups: `file` is the policy file (exec.approvals.get), `toolsExec` is
   *  kaijibot.json's tools.exec (config.get) — or "reject" when the config cannot be read. */
  function policyRequest(
    log: RequestLog,
    policy: { file: Record<string, unknown>; toolsExec?: Record<string, unknown> | "reject" },
  ): GatewayRequest {
    const fn = (method: string, params?: unknown) => {
      log.push({ method, params });
      if (method === "exec.approvals.get") {
        return Promise.resolve({ path: "/approvals.json", exists: true, file: policy.file });
      }
      if (method === "config.get") {
        return policy.toolsExec === "reject"
          ? Promise.reject(new Error("no config"))
          : Promise.resolve({
              exists: true,
              resolved: { tools: { exec: policy.toolsExec ?? {} } },
            });
      }
      if (method === "exec.approval.get") {
        return Promise.resolve({
          id: "ap3",
          allowedDecisions: ["allow-once", "deny"],
          expiresAtMs: T0 + 1_000_000,
        });
      }
      return Promise.resolve({ ok: true });
    };
    return fn as GatewayRequest;
  }

  const command = item("approval.exec", {
    id: "approval.exec:ap3",
    agentId: "main",
    createdAt: T0 - 70_000,
    updatedAt: T0 - 70_000,
    detail: { kind: "approval.exec", approvalId: "ap3", command: "rm -rf dist" },
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("「已等」 reads on the card and moves every minute", () => {
    vi.useFakeTimers({ now: T0 });
    const view = render(<AttentionCard item={command} request={makeRequest([])} />);
    const waited = () => view.getByTestId("attention-waited").textContent;
    expect(waited()).toBe("Waiting 1m");
    // The tick is aligned to the minute, not to the mount: 12:00:30 → 12:01:00 is the first
    // one, and the wait is then 100 s — still one whole minute.
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(waited()).toBe("Waiting 1m");
    // The next one, 12:02:00, finds 160 s.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(waited()).toBe("Waiting 2m");
  });

  it("more than a day reads in days", () => {
    vi.useFakeTimers({ now: T0 });
    render(
      <AttentionCard
        item={{
          ...command,
          createdAt: T0 - 26 * 3_600_000,
          updatedAt: T0 - 26 * 3_600_000,
        }}
        request={makeRequest([])}
      />,
    );
    expect(screen.getByTestId("attention-waited").textContent).toBe("Waiting 1d 2h");
  });

  it("the question is drawn once, and the card says it wants a choice", () => {
    render(
      <AttentionCard
        item={item("question", {
          id: "question:q9",
          detail: { question: "周报发到哪", options: ["邮件", "飞书"] },
        })}
      />,
    );
    const text = screen.getByTestId("attention-card").textContent ?? "";
    expect(text).toContain("It needs you to choose: 周报发到哪");
    expect(text.split("周报发到哪").length - 1).toBe(1);
  });

  it("asks before every command and drops it unanswered: the card says it stops", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={command}
        request={policyRequest(log, {
          file: { version: 1, defaults: { ask: "always", askFallback: "deny" } },
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("attention-expiry").textContent).toBe("At the deadline it stops");
    });
  });

  it("a fallback that lets the command run says so", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={command}
        request={policyRequest(log, {
          file: { version: 1, defaults: { ask: "always", askFallback: "full" } },
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("attention-expiry").textContent).toBe("At the deadline it runs it");
    });
  });

  it("an allowlist fallback is spelled both ways", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={command}
        request={policyRequest(log, {
          file: { version: 1, defaults: { ask: "always", askFallback: "allowlist" } },
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("attention-expiry").textContent).toBe(
        "Commands on the allowlist run; the rest stop",
      );
    });
  });

  it("the stricter of the two settings decides: a file that never asks, a config that always asks", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={command}
        request={policyRequest(log, {
          file: { version: 1, defaults: { ask: "off", askFallback: "full" } },
          toolsExec: { ask: "always" },
        })}
      />,
    );
    // Every command is asked (kaijibot.json), and the fallback stays the file's: it runs.
    await waitFor(() => {
      expect(screen.getByTestId("attention-expiry").textContent).toBe("At the deadline it runs it");
    });
  });

  it("an agent's own policy outranks the defaults", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={command}
        request={policyRequest(log, {
          file: {
            version: 1,
            defaults: { ask: "always", askFallback: "full" },
            agents: { main: { askFallback: "deny" } },
          },
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("attention-expiry").textContent).toBe("At the deadline it stops");
    });
  });

  it("says nothing about the deadline when the setting cannot be read", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={command}
        request={policyRequest(log, {
          file: { version: 1, defaults: { ask: "always", askFallback: "deny" } },
          toolsExec: "reject",
        })}
      />,
    );
    await waitFor(() => {
      expect(log.some((entry) => entry.method === "config.get")).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("attention-expiry")).toBeNull();
    // Not knowing is not a failure of the card: the buttons stay, no error line.
    expect(screen.queryByTestId("attention-error")).toBeNull();
    expect(screen.getByTestId("attention-allow-once")).toBeDefined();
  });

  it("a card that is not a command asks nothing about the policy", async () => {
    const log: RequestLog = [];
    render(
      <AttentionCard
        item={item("question", { id: "question:q9", detail: { question: "哪天？" } })}
        request={policyRequest(log, { file: { version: 1, defaults: {} } })}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(log.filter((entry) => entry.method === "exec.approvals.get")).toEqual([]);
    expect(log.filter((entry) => entry.method === "config.get")).toEqual([]);
  });
});

// N3 (.goal/SPEC-needs-you-activity.md §3): the card's head is the way into the drawer — it
// opens the item when the page asks for it, and the buttons inside the card are not that.
describe("AttentionCard opens (N3)", () => {
  const command = item("approval.exec", {
    id: "approval.exec:ap5",
    detail: { kind: "approval.exec", approvalId: "ap5", command: "ls" },
  });

  it("the head opens the item when asked; deciding on the card does not", async () => {
    const onOpen = vi.fn();
    const log: RequestLog = [];
    render(<AttentionCard item={command} request={makeRequest(log)} onOpen={onOpen} />);
    fireEvent.click(screen.getByTestId("attention-open"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("attention-allow-once"));
    await waitFor(() => {
      expect(log.some((entry) => entry.method === "exec.approval.resolve")).toBe(true);
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("without a way to open, the head is not a button", () => {
    render(<AttentionCard item={command} request={makeRequest([])} />);
    expect(screen.queryByTestId("attention-open")).toBeNull();
  });
});

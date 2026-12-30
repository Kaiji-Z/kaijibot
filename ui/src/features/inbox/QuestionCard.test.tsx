// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../../app/gateway-connection.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { i18n } from "../../i18n/index.ts";
import type { GatewayRequest } from "../../rpc/attention.ts";
import { installFakeStorage } from "../../test-fixtures/fake-storage.ts";
import { installFakeWebSocket } from "../../test-fixtures/fake-websocket.ts";
import { QuestionCard } from "./question-card.tsx";

// §8.8: the answer card offers one button per option plus a free input; both call
// `question.answer` with the item's id; a failure keeps the card with the error inline.

function item(): AttentionItem {
  return {
    id: "question:q1",
    kind: "question",
    status: "open",
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    detail: {
      kind: "question",
      questionId: "question:q1",
      question: "Which way?",
      options: ["fast", "safe"],
    },
  };
}

type RequestLog = Array<{ method: string; params: unknown }>;

function makeRequest(log: RequestLog, failOn?: string): GatewayRequest {
  const fn = (method: string, params?: unknown) => {
    log.push({ method, params });
    if (method === failOn) {
      return Promise.reject(new Error("gateway exploded"));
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

describe("QuestionCard", () => {
  it("renders the question with an option button and a free input", () => {
    const log: RequestLog = [];
    render(<QuestionCard item={item()} request={makeRequest(log)} />);
    expect(screen.getByTestId("question-card").textContent).toContain("Which way?");
    expect(screen.getByTestId("question-option-fast").textContent).toBe("fast");
    expect(screen.getByTestId("question-option-safe").textContent).toBe("safe");
    expect(screen.getByTestId("question-send").hasAttribute("disabled")).toBe(true);
  });

  it("an option click calls question.answer with the item id", async () => {
    const log: RequestLog = [];
    render(<QuestionCard item={item()} request={makeRequest(log)} />);
    fireEvent.click(screen.getByTestId("question-option-safe"));
    await waitFor(() => {
      expect(log).toContainEqual({
        method: "question.answer",
        params: { id: "question:q1", answer: "safe" },
      });
    });
  });

  it("a typed answer sends on the button and on Enter", async () => {
    const log: RequestLog = [];
    render(<QuestionCard item={item()} request={makeRequest(log)} />);
    const input = screen.getByTestId("question-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "my own answer" } });
    fireEvent.click(screen.getByTestId("question-send"));
    await waitFor(() => {
      expect(log).toContainEqual({
        method: "question.answer",
        params: { id: "question:q1", answer: "my own answer" },
      });
    });
    fireEvent.change(input, { target: { value: "second answer" } });
    // The success gate re-enables the controls shortly after the first send.
    await waitFor(() => {
      expect(input.disabled).toBe(false);
    });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(log).toContainEqual({
        method: "question.answer",
        params: { id: "question:q1", answer: "second answer" },
      });
    });
  });

  it("a failing answer keeps the card and shows the error inline", async () => {
    const log: RequestLog = [];
    render(<QuestionCard item={item()} request={makeRequest(log, "question.answer")} />);
    fireEvent.click(screen.getByTestId("question-option-fast"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("gateway exploded");
    });
    expect(screen.getByTestId("question-card")).toBeDefined();
  });

  // N3: in the phone's drawer the question is answered from the footer, and the drawer closes
  // on an answer that was accepted — not on one that was refused.
  it("reports back when the answer is accepted", async () => {
    const onAnswered = vi.fn();
    const log: RequestLog = [];
    render(<QuestionCard item={item()} request={makeRequest(log)} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByTestId("question-option-fast"));
    await waitFor(() => {
      expect(onAnswered).toHaveBeenCalledTimes(1);
    });
  });

  it("does not report back when the answer is refused", async () => {
    const onAnswered = vi.fn();
    const log: RequestLog = [];
    render(
      <QuestionCard
        item={item()}
        request={makeRequest(log, "question.answer")}
        onAnswered={onAnswered}
      />,
    );
    fireEvent.click(screen.getByTestId("question-option-fast"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("gateway exploded");
    });
    expect(onAnswered).not.toHaveBeenCalled();
  });
});

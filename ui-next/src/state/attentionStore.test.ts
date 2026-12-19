import { describe, expect, it } from "vitest";
import type { AttentionItem } from "../domain/types.ts";
import type { GatewayFrame } from "../gateway/frames.ts";
import {
  applyAttentionEvent,
  applyAttentionFrame,
  EMPTY_ATTENTION_STATE,
} from "./attentionStore.ts";

const item = (id: string, status: AttentionItem["status"] = "open"): AttentionItem => ({
  id,
  kind: "approval.exec",
  status,
  createdAt: 1,
  updatedAt: 1,
  detail: {},
});

const changed = (payload: Record<string, unknown>): GatewayFrame => ({
  type: "event",
  event: "attention.changed",
  payload,
});

describe("applyAttentionEvent", () => {
  it("added and updated upsert by id, newest first", () => {
    let state = applyAttentionEvent(EMPTY_ATTENTION_STATE, { reason: "added", item: item("a") });
    state = applyAttentionEvent(state, { reason: "added", item: item("b") });
    expect(state.items.map((entry) => entry.id)).toEqual(["b", "a"]);
    state = applyAttentionEvent(state, {
      reason: "updated",
      item: item("a", "acknowledged"),
    });
    expect(state.items.map((entry) => entry.status)).toEqual(["open", "acknowledged"]);
  });

  it("removed drops by id, bulk replaces the list", () => {
    let state = applyAttentionEvent(EMPTY_ATTENTION_STATE, {
      reason: "bulk",
      items: [item("a"), item("b")],
    });
    state = applyAttentionEvent(state, { reason: "removed", id: "a" });
    expect(state.items.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("unknown reasons and incomplete payloads change nothing", () => {
    const state = applyAttentionEvent(EMPTY_ATTENTION_STATE, { reason: "added" });
    expect(state).toEqual(EMPTY_ATTENTION_STATE);
  });

  it("applyAttentionFrame only reacts to attention.changed", () => {
    const state = applyAttentionFrame(
      EMPTY_ATTENTION_STATE,
      changed({ reason: "added", item: item("x") }),
    );
    expect(state.items.map((entry) => entry.id)).toEqual(["x"]);
    expect(applyAttentionFrame(state, { type: "event", event: "chat", payload: {} })).toBe(state);
  });
});

import { describe, expect, it } from "vitest";
import {
  createDraftStore,
  draftOf,
  EMPTY_DRAFT,
  MAX_DRAFTS,
  patchDraft,
  type DraftState,
} from "./draftStore.ts";
import { createAppStores } from "./stores.ts";

// Spec §14.4: drafts are kept by session key, a bounded number of them, the one written longest
// ago leaving first.

const empty: DraftState = { byKey: {}, order: [], patch: () => {} };

describe("the draft store (spec §14.4)", () => {
  it("a conversation without a draft has the empty one", () => {
    expect(draftOf(empty, "agent:main:main")).toBe(EMPTY_DRAFT);
  });

  it("a patch lands on its own conversation only, over what was there", () => {
    let state = patchDraft(empty, "a", { text: "one" });
    state = patchDraft(state, "b", { text: "two" });
    state = patchDraft(state, "a", { mode: "queue" });
    expect(draftOf(state, "a")).toEqual({
      text: "one",
      mode: "queue",
      think: null,
      model: null,
      handoffTo: null,
    });
    expect(draftOf(state, "b").text).toBe("two");
    expect(state.order).toEqual(["b", "a"]);
  });

  it("writing again moves a conversation to the newest end", () => {
    let state = patchDraft(empty, "a", { text: "first" });
    state = patchDraft(state, "b", { text: "second" });
    state = patchDraft(state, "a", { text: "again" });
    expect(state.order).toEqual(["b", "a"]);
  });

  it(`no more than ${MAX_DRAFTS} conversations keep a draft, the one written longest ago leaving first`, () => {
    let state = empty;
    for (let index = 0; index < MAX_DRAFTS + 2; index += 1) {
      state = patchDraft(state, `agent:${index}:main`, { text: String(index) });
    }
    expect(state.order).toHaveLength(MAX_DRAFTS);
    expect(state.byKey["agent:0:main"]).toBeUndefined();
    expect(state.byKey["agent:1:main"]).toBeUndefined();
    expect(draftOf(state, `agent:${MAX_DRAFTS + 1}:main`).text).toBe(String(MAX_DRAFTS + 1));
  });

  it("the store's patch is the reducer", () => {
    const store = createDraftStore();
    store.getState().patch("a", { text: "one" });
    expect(draftOf(store.getState(), "a").text).toBe("one");
  });

  it("the app's stores carry it", () => {
    const stores = createAppStores();
    stores.drafts.getState().patch("agent:main:main", { text: "hi" });
    expect(draftOf(stores.drafts.getState(), "agent:main:main").text).toBe("hi");
  });
});

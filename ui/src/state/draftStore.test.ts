import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFakeStorage } from "../test-fixtures/fake-storage.ts";
import {
  createDraftStore,
  DRAFTS_KEY,
  draftOf,
  EMPTY_DRAFT,
  focusAskOf,
  MAX_DRAFTS,
  patchDraft,
  type DraftState,
} from "./draftStore.ts";
import { createAppStores } from "./stores.ts";

// Spec §14.4: drafts are kept by session key, a bounded number of them, the one written longest
// ago leaving first.

// Every test gets a browser storage of its own (the drafts are kept there, chat-parity C5), so
// one test's box is never another's.
let storage: ReturnType<typeof installFakeStorage> | null = null;
beforeEach(() => {
  storage = installFakeStorage("localStorage");
});
afterEach(() => {
  storage?.restore();
  storage = null;
});

const empty: DraftState = {
  byKey: {},
  order: [],
  focusAsk: {},
  patch: () => {},
  askFocus: () => {},
};

describe("the draft store (spec §14.4)", () => {
  it("a conversation without a draft has the empty one", () => {
    expect(draftOf(empty, "agent:main:main")).toBe(EMPTY_DRAFT);
  });

  it("a patch lands on its own conversation only, over what was there", () => {
    let state = patchDraft(empty, "a", { text: "one" });
    state = patchDraft(state, "b", { text: "two" });
    state = patchDraft(state, "a", { mode: "queue" });
    expect(draftOf(state, "a")).toEqual({ text: "one", mode: "queue" });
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

  // 编辑 (chat-parity C2, 2026-12-28): the page fills the box with a message's words; the
  // composer owns the field, so the page asks it for the keyboard. The ask names the
  // conversation and counts, so asking twice is two asks.
  it("a focus ask names its conversation and is not a draft", () => {
    const store = createDraftStore();
    expect(focusAskOf(store.getState(), "a")).toBe(0);
    store.getState().askFocus("a");
    store.getState().askFocus("a");
    store.getState().askFocus("b");
    expect(focusAskOf(store.getState(), "a")).toBe(2);
    expect(focusAskOf(store.getState(), "b")).toBe(1);
    expect(store.getState().byKey).toEqual({});
  });
});

// 草稿 (chat-parity C5, 2026-12-28): what the user typed and did not send outlives the page —
// it is kept in the browser's storage per conversation, and is back in the box when the page is
// opened again. The storage is a browser's: it can be full, blocked, or hold an old record.
describe("the draft outlives the page", () => {
  let installed: ReturnType<typeof installFakeStorage> | null = null;
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    installed = installFakeStorage("localStorage");
  });

  afterEach(() => {
    installed?.restore();
    installed = null;
  });

  it("what was typed is back when the store is made again, each conversation its own", () => {
    const first = createDraftStore();
    first.getState().patch("a", { text: "周末去哪儿", mode: "queue" });
    first.getState().patch("b", { text: "第二段" });
    first.getState().askFocus("a");

    const again = createDraftStore();
    expect(draftOf(again.getState(), "a")).toEqual({ text: "周末去哪儿", mode: "queue" });
    expect(draftOf(again.getState(), "b")).toEqual({ text: "第二段", mode: "steer" });
    expect(again.getState().order).toEqual(["a", "b"]);
    // The keyboard ask is of the moment, not of the page: it does not come back.
    expect(focusAskOf(again.getState(), "a")).toBe(0);
  });

  it("a box emptied — a send took the words — is empty when the page comes back", () => {
    const first = createDraftStore();
    first.getState().patch("a", { text: "发出去了" });
    first.getState().patch("a", { text: "" });
    const again = createDraftStore();
    expect(draftOf(again.getState(), "a").text).toBe("");
    expect(draftOf(again.getState(), "zzz").text).toBe("");
  });

  it("no more conversations are kept than before", () => {
    const first = createDraftStore();
    for (let index = 0; index < MAX_DRAFTS + 2; index += 1) {
      first.getState().patch(`agent:${index}:main`, { text: String(index) });
    }
    const again = createDraftStore();
    expect(again.getState().order).toHaveLength(MAX_DRAFTS);
    expect(draftOf(again.getState(), "agent:0:main").text).toBe("");
    expect(draftOf(again.getState(), `agent:${MAX_DRAFTS + 1}:main`).text).toBe(
      String(MAX_DRAFTS + 1),
    );
  });

  it("a stored record that is not a draft record is ignored, entry by entry", () => {
    const storage = globalThis.localStorage;
    storage.setItem(DRAFTS_KEY, "{not json");
    expect(createDraftStore().getState().byKey).toEqual({});
    storage.setItem(DRAFTS_KEY, JSON.stringify({ byKey: { a: { text: 5 } }, order: "x" }));
    expect(createDraftStore().getState().byKey).toEqual({});
    storage.setItem(
      DRAFTS_KEY,
      JSON.stringify({
        byKey: {
          a: { text: "留着的", mode: "queue" },
          b: { text: "没有模式" },
          c: { mode: "queue" },
        },
        order: ["c", "a", "gone", 7],
      }),
    );
    const state = createDraftStore().getState();
    // What has words is kept, a missing send mode is the composer's own; a row without words,
    // a name that is not in the record and a name that is not a string are dropped.
    expect(state.byKey).toEqual({
      a: { text: "留着的", mode: "queue" },
      b: { text: "没有模式", mode: "steer" },
    });
    expect(state.order).toEqual(["a", "b"]);
    // Nothing else in the storage is the drafts'.
    storage.setItem("kaijibot.control.display.v1", '{"replyMeta":false}');
    expect(createDraftStore().getState().byKey).toEqual(state.byKey);
  });

  it("a storage that will not answer is no trouble: the box works for this page", () => {
    installed?.restore();
    const blocked = {
      get length(): number {
        throw new Error("blocked");
      },
      clear() {
        throw new Error("blocked");
      },
      getItem(): string | null {
        throw new Error("blocked");
      },
      key(): string | null {
        throw new Error("blocked");
      },
      removeItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    } satisfies Storage;
    Object.defineProperty(globalThis, "localStorage", {
      value: blocked,
      configurable: true,
      writable: true,
    });
    try {
      const store = createDraftStore();
      store.getState().patch("a", { text: "这一页里还在" });
      expect(draftOf(store.getState(), "a").text).toBe("这一页里还在");
    } finally {
      if (original) {
        Object.defineProperty(globalThis, "localStorage", original);
      } else {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    }
  });
});

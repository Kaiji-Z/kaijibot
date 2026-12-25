import { beforeEach, describe, expect, it } from "vitest";
import { installFakeStorage } from "../test-fixtures/fake-storage.ts";
import { DEFAULT_DISPLAY_PREFS, DISPLAY_PREFS_KEY, displayPrefsStore } from "./display-prefs.ts";

// The Control UI's display switches (the reply-metadata ⓘ line for now), remembered per
// browser like the pane widths are. The reply line defaults ON — the operator's decision
// (2026-12-25), a deliberate exception to the verification protocol's default-off rule,
// recorded in docs/ACCEPTANCE.md; the switch itself stays, and off == pre-change.

beforeEach(() => {
  installFakeStorage("localStorage");
  displayPrefsStore.reload();
});

describe("displayPrefsStore", () => {
  it("defaults to the reply-metadata line shown", () => {
    expect(displayPrefsStore.get()).toEqual({ replyMeta: true });
    expect(DEFAULT_DISPLAY_PREFS).toEqual({ replyMeta: true });
  });

  it("persists a change and notifies subscribers", () => {
    let notified = 0;
    const off = displayPrefsStore.subscribe(() => {
      notified += 1;
    });
    displayPrefsStore.setReplyMeta(false);
    expect(notified).toBe(1);
    expect(displayPrefsStore.get()).toEqual({ replyMeta: false });
    expect(JSON.parse(window.localStorage.getItem(DISPLAY_PREFS_KEY) ?? "null")).toEqual({
      replyMeta: false,
    });
    off();
  });

  it("reloads a stored value and repairs an unusable one to the default", () => {
    window.localStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify({ replyMeta: false }));
    displayPrefsStore.reload();
    expect(displayPrefsStore.get().replyMeta).toBe(false);

    window.localStorage.setItem(DISPLAY_PREFS_KEY, "not json");
    expect(displayPrefsStore.parse("not json")).toEqual(DEFAULT_DISPLAY_PREFS);
    displayPrefsStore.reload();
    expect(displayPrefsStore.get()).toEqual(DEFAULT_DISPLAY_PREFS);
  });
});

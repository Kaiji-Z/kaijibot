import { describe, expect, it } from "vitest";
import {
  hasBundledChannelPersistedAuthState,
  listBundledChannelIdsWithPersistedAuthState,
} from "./persisted-auth-state.js";

describe("bundled channel persisted-auth metadata", () => {
  // whatsapp is the reference persistedAuthState channel and ships only with
  // upstream KaijiBot forks — skip while no bundled channel declares it.
  it.skipIf(listBundledChannelIdsWithPersistedAuthState().length === 0)(
    "lists shipped persisted-auth metadata channels",
    () => {
      expect(listBundledChannelIdsWithPersistedAuthState()).toContain("whatsapp");
    },
  );

  it("does not report auth state for channels without bundled metadata", () => {
    expect(
      hasBundledChannelPersistedAuthState({
        channelId: "discord",
        cfg: {},
        env: {},
      }),
    ).toBe(false);
  });
});

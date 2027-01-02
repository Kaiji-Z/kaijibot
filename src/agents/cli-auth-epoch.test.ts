import { afterEach, describe, expect, it } from "vitest";
import type { AuthProfileStore } from "./auth-profiles/types.js";
import {
  resetCliAuthEpochTestDeps,
  resolveCliAuthEpoch,
  setCliAuthEpochTestDeps,
} from "./cli-auth-epoch.js";

// The epoch is the auth profile's: a vendor CLI's own login is not read (2027-01-02), so a run
// without a profile has none and the store is the only thing that moves it.
describe("resolveCliAuthEpoch", () => {
  afterEach(() => {
    resetCliAuthEpochTestDeps();
  });

  it("returns undefined without an auth profile, and for a profile the store does not have", async () => {
    setCliAuthEpochTestDeps({
      loadAuthProfileStoreForRuntime: () => ({
        version: 1,
        profiles: {},
      }),
    });

    await expect(resolveCliAuthEpoch({})).resolves.toBeUndefined();
    await expect(resolveCliAuthEpoch({ authProfileId: "  " })).resolves.toBeUndefined();
    await expect(resolveCliAuthEpoch({ authProfileId: "google:work" })).resolves.toBeUndefined();
  });

  it("changes when the auth profile's credential changes, and stays put while it does", async () => {
    let store: AuthProfileStore = {
      version: 1,
      profiles: {
        "anthropic:work": {
          type: "oauth",
          provider: "anthropic",
          access: "access-a",
          refresh: "refresh",
          expires: 1,
        },
      },
    };
    setCliAuthEpochTestDeps({
      loadAuthProfileStoreForRuntime: () => store,
    });

    const first = await resolveCliAuthEpoch({ authProfileId: "anthropic:work" });
    const again = await resolveCliAuthEpoch({ authProfileId: "anthropic:work" });
    store = {
      version: 1,
      profiles: {
        "anthropic:work": {
          type: "oauth",
          provider: "anthropic",
          access: "access-b",
          refresh: "refresh",
          expires: 1,
        },
      },
    };
    const second = await resolveCliAuthEpoch({ authProfileId: "anthropic:work" });

    expect(first).toBeDefined();
    expect(again).toBe(first);
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it("reads the store read-only, without a keychain prompt", async () => {
    const loads: Array<unknown> = [];
    setCliAuthEpochTestDeps({
      loadAuthProfileStoreForRuntime: (...args) => {
        loads.push(args);
        return { version: 1, profiles: {} };
      },
    });

    await resolveCliAuthEpoch({ authProfileId: "anthropic:work" });

    expect(loads).toEqual([[undefined, { readOnly: true, allowKeychainPrompt: false }]]);
  });
});

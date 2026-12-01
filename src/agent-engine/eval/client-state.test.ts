import { afterEach, describe, expect, it } from "vitest";
import { pinProcessStateDir } from "../ab/setup.js";

// The first smoke run of the eval refused, by its own tripwire, a write under
// the real state directory: the runner's gateway client stored the device token
// the eval gateway had issued. Nothing was written; these tests cover the fix.

const ORIGINAL = process.env.KAIJIBOT_STATE_DIR;

afterEach(() => {
  if (ORIGINAL === undefined) {
    delete process.env.KAIJIBOT_STATE_DIR;
  } else {
    process.env.KAIJIBOT_STATE_DIR = ORIGINAL;
  }
});

describe("pinProcessStateDir", () => {
  it("points the process's state directory at the copy until released", () => {
    delete process.env.KAIJIBOT_STATE_DIR;
    const release = pinProcessStateDir("/copy/state");
    expect(process.env.KAIJIBOT_STATE_DIR).toBe("/copy/state");
    release();
    expect(process.env.KAIJIBOT_STATE_DIR).toBeUndefined();
  });

  it("puts back what was there before", () => {
    process.env.KAIJIBOT_STATE_DIR = "/before";
    const release = pinProcessStateDir("/copy/state");
    release();
    expect(process.env.KAIJIBOT_STATE_DIR).toBe("/before");
  });
});

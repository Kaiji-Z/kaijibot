import { describe, expect, it } from "vitest";
import entry from "./index.js";
import { weixinPlugin } from "./src/channel.js";

describe("wechat channel entry", () => {
  // A config read settles the channel by what its entry states and leaves the plugin unloaded,
  // so what it states has to be what the plugin reports.
  it("states on the entry that its plugin has no doctor", () => {
    expect(weixinPlugin.doctor).toBeUndefined();
    expect(entry.doctor).toBeNull();
  });
});

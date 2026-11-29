import path from "node:path";
import { describe, expect, it } from "vitest";
import { withTempHome } from "../../../test/helpers/temp-home.js";
import { PARITY_HOME_OPTIONS } from "./parity-home.js";

describe("parity home options", () => {
  it("give every scenario a home path of the same length, across digits of the case number", async () => {
    const homes: string[] = [];
    // More than ten, so that the case number gains a digit on the way. The case
    // number counts per prefix inside a worker, so the parity suite and this
    // test would share one counter when both land in the same worker; this
    // test keeps to a prefix of its own and starts at zero whichever file ran
    // before it.
    const prefix = `${PARITY_HOME_OPTIONS.prefix}home-`;
    for (let index = 0; index < 12; index += 1) {
      homes.push(
        await withTempHome(async (home) => home, {
          ...PARITY_HOME_OPTIONS,
          prefix,
          skipSessionCleanup: true,
        }),
      );
    }

    expect(new Set(homes.map((home) => home.length)).size).toBe(1);
    expect(homes.map((home) => path.basename(home))).toEqual([
      "case-000000",
      "case-000001",
      "case-000002",
      "case-000003",
      "case-000004",
      "case-000005",
      "case-000006",
      "case-000007",
      "case-000008",
      "case-000009",
      "case-000010",
      "case-000011",
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { parseArgs, parseLoopSwitch, parseScalar, readDirectHosts } from "./args.js";

describe("parseArgs", () => {
  it("defaults to three attempts and no filter, comparison or switch", () => {
    expect(parseArgs(["--label", "baseline"])).toEqual({
      command: "run",
      k: 3,
      label: "baseline",
      compare: null,
      filter: null,
      loopSwitches: {},
      fresh: false,
      debugContext: false,
    });
  });

  it("reads every flag", () => {
    const args = parseArgs([
      "--label",
      "final",
      "--k",
      "5",
      "--compare",
      "baseline",
      "--filter",
      "tool,web",
      "--set",
      "agents.defaults.loop.stableSystemPrompt=true",
      "--set",
      "agents.defaults.loop.contextBudgetTokens=200000",
      "--fresh",
      "--debug-context",
    ]);
    expect(args).toMatchObject({
      k: 5,
      compare: "baseline",
      filter: "tool,web",
      loopSwitches: { stableSystemPrompt: true, contextBudgetTokens: 200_000 },
      fresh: true,
      debugContext: true,
    });
  });

  it("lists the task set without a label", () => {
    expect(parseArgs(["--list"]).command).toBe("list");
  });

  it("refuses what it does not understand", () => {
    expect(() => parseArgs([])).toThrow(/--label is required/);
    expect(() => parseArgs(["--label", "x", "--k", "0"])).toThrow(/positive integer/);
    expect(() =>
      parseArgs(["--label", "x", "--set", "agents.defaults.model.primary=zai/x"]),
    ).toThrow(/--set takes agents\.defaults\.loop/);
    expect(() => parseArgs(["--label", "x", "--set", "agents.defaults.loop.a.b=true"])).toThrow(
      /--set takes agents\.defaults\.loop/,
    );
    expect(() => parseArgs(["--label", "x", "--compare"])).toThrow(/--compare needs a value/);
    expect(() => parseArgs(["--label", "x", "--nope"])).toThrow(
      /unknown or incomplete argument --nope/,
    );
  });
});

describe("parseLoopSwitch and parseScalar", () => {
  it("reads booleans and integers as values and the rest as text", () => {
    expect(parseScalar("true")).toBe(true);
    expect(parseScalar("false")).toBe(false);
    expect(parseScalar("150000")).toBe(150_000);
    expect(parseScalar("-3")).toBe(-3);
    expect(parseScalar("1.5")).toBe("1.5");
    expect(parseLoopSwitch("agents.defaults.loop.stepBudgetHard=150")).toEqual([
      "stepBudgetHard",
      150,
    ]);
  });
});

describe("readDirectHosts", () => {
  it("returns the default carve-out without the variable", () => {
    expect(readDirectHosts(undefined)).toEqual(["api.z.ai", "open.bigmodel.cn"]);
  });

  it("reads a comma-separated list and drops empty entries", () => {
    expect(readDirectHosts(" api.example.com, ,beta.io ")).toEqual(["api.example.com", "beta.io"]);
  });

  it("refuses anything that is not a host name", () => {
    expect(() => readDirectHosts("http://x")).toThrow(/comma-separated host names/);
    expect(() => readDirectHosts("a b")).toThrow(/comma-separated host names/);
  });
});

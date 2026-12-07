import { describe, expect, it } from "vitest";
import { gatewayPortCommandLineRegexSource, isGatewayPort } from "./gateway-port-pattern.js";

// The command lines of one gateway as the Task Scheduler started it on Windows 11
// (2026-12-06): the entry, and the process the entry starts for itself.
const NODE = '"D:\\Program Files\\nodejs\\node.exe"';
const ENTRY = " D:\\apps\\node_modules\\kaijibot\\dist\\entry.js";
const entry = (args: string) => `${NODE} ${ENTRY} ${args}`;
const child = (args: string) => `${NODE} --disable-warning=ExperimentalWarning${ENTRY} ${args}`;

function patternFor(port: number): RegExp {
  return new RegExp(gatewayPortCommandLineRegexSource(port));
}

describe("gateway port command line pattern", () => {
  it("matches both processes of a gateway started for the port", () => {
    const pattern = patternFor(18997);
    expect(pattern.test(entry("gateway --port 18997"))).toBe(true);
    expect(pattern.test(child("gateway --port 18997"))).toBe(true);
  });

  it("accepts the port written as --port=<n> and options after it", () => {
    const pattern = patternFor(18997);
    expect(pattern.test(entry("gateway --port=18997"))).toBe(true);
    expect(pattern.test(entry("gateway --port 18997 --verbose"))).toBe(true);
  });

  it.each([
    ["a port that is a prefix of the wanted one", entry("gateway --port 1899")],
    ["a port that starts with the wanted one", entry("gateway --port 189971")],
    ["another port", entry("gateway --port 18789")],
    ["a CLI subcommand", entry("gateway restart")],
    ["a CLI subcommand that is given the port", entry("gateway status --port 18997")],
    ["another command on the port", entry("node run --port 18997")],
    ["a path that merely contains the word", entry("--label gateway-data --port 18997")],
  ])("does not match %s", (_name, commandLine) => {
    expect(patternFor(18997).test(commandLine)).toBe(false);
  });

  it("tells a port from anything that would end up inside the pattern", () => {
    expect(isGatewayPort(18997)).toBe(true);
    expect(isGatewayPort(1)).toBe(true);
    expect(isGatewayPort(65535)).toBe(true);
    for (const value of [0, -1, 65536, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(isGatewayPort(value)).toBe(false);
    }
  });
});

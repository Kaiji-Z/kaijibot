/**
 * The eval runner's command line.
 *
 *   --k <n>                  attempts per task (default 3)
 *   --label <name>           the run's label: its copy and its results directory
 *   --compare <label>        set the run against an earlier label's report
 *   --filter <list>          comma-separated task ids and categories
 *   --set agents.defaults.loop.<name>=<value>   a loop switch in the copy's config
 *   --set agents.defaults.thinkingDefault=<value> / --set agents.defaults.thinkingAuto.<name>=<value>
 *                            the auto-thinking knobs (A/B arm selection)
 *   --fresh                  replace the label's earlier copy and results
 *   --debug-context          the gateway's KAIJIBOT_DEBUG_CONTEXT output
 *   --list                   print the task set
 */

import type { LoopSwitches } from "./setup.js";

export type Args = {
  command: "run" | "list";
  k: number;
  label: string;
  compare: string | null;
  filter: string | null;
  loopSwitches: LoopSwitches;
  /** Full-path config overrides outside the loop block (auto thinking A/B). */
  configSwitches: Record<string, unknown>;
  fresh: boolean;
  debugContext: boolean;
};

/** Comma-separated host names that reach the model API without the proxy. */
export const DIRECT_HOSTS_ENV = "KAIJIBOT_EVAL_DIRECT_HOSTS";
/** The model host reset connections through this machine's proxy on 2026-11-30. */
export const DEFAULT_DIRECT_HOSTS: readonly string[] = ["api.z.ai", "open.bigmodel.cn"];

const LOOP_SWITCH_PREFIX = "agents.defaults.loop.";

/** Config paths outside the loop block the A/B arm selection may set. */
const CONFIG_SET_PATHS: readonly RegExp[] = [
  /^agents\.defaults\.thinkingDefault$/,
  /^agents\.defaults\.thinkingAuto\.[A-Za-z][A-Za-z0-9]*$/,
];

function positiveInt(raw: string | undefined, flag: string): number {
  const value = Number(raw);
  if (raw === undefined || !Number.isInteger(value) || value < 1) {
    throw new Error(`${flag} takes a positive integer`);
  }
  return value;
}

/** `true`, `false`, an integer or the text itself: what a `--set` value may be. */
export function parseScalar(raw: string): unknown {
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  return /^-?\d+$/.test(raw) ? Number(raw) : raw;
}

/** `agents.defaults.loop.<name>=<value>` as `[name, value]`. */
export function parseLoopSwitch(raw: string): [string, unknown] {
  const equals = raw.indexOf("=");
  const key = raw.slice(0, equals);
  if (equals < 1 || !/^agents\.defaults\.loop\.[A-Za-z][A-Za-z0-9]*$/.test(key)) {
    throw new Error(`--set takes agents.defaults.loop.<name>=<value>; got ${raw}`);
  }
  return [key.slice(LOOP_SWITCH_PREFIX.length), parseScalar(raw.slice(equals + 1))];
}

/** An auto-thinking knob as `[fullPath, value]`, or null when the path is not one. */
export function parseConfigSwitch(raw: string): [string, unknown] | null {
  const equals = raw.indexOf("=");
  const key = raw.slice(0, equals);
  if (equals < 1 || !CONFIG_SET_PATHS.some((pattern) => pattern.test(key))) {
    return null;
  }
  return [key, parseScalar(raw.slice(equals + 1))];
}

export function parseArgs(argv: readonly string[]): Args {
  const args: Args = {
    command: "run",
    k: 3,
    label: "",
    compare: null,
    filter: null,
    loopSwitches: {},
    configSwitches: {},
    fresh: false,
    debugContext: false,
  };
  if (argv[0] === "--list" || argv[0] === "list") {
    return { ...args, command: "list" };
  }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    switch (flag) {
      case "--k":
        args.k = positiveInt(value, flag);
        index += 1;
        break;
      case "--label":
        if (value === undefined || value === "") {
          throw new Error("--label needs a value");
        }
        args.label = value;
        index += 1;
        break;
      case "--compare":
      case "--filter":
        if (value === undefined || value === "") {
          throw new Error(`${flag} needs a value`);
        }
        if (flag === "--compare") {
          args.compare = value;
        } else {
          args.filter = value;
        }
        index += 1;
        break;
      case "--set": {
        if (value === undefined) {
          throw new Error("--set needs agents.defaults.loop.<name>=<value>");
        }
        const configSwitch = parseConfigSwitch(value);
        if (configSwitch !== null) {
          const [fullPath, switchValue] = configSwitch;
          args.configSwitches = { ...args.configSwitches, [fullPath]: switchValue };
        } else {
          const [name, switchValue] = parseLoopSwitch(value);
          args.loopSwitches = { ...args.loopSwitches, [name]: switchValue };
        }
        index += 1;
        break;
      }
      case "--fresh":
        args.fresh = true;
        break;
      case "--debug-context":
        args.debugContext = true;
        break;
      default:
        throw new Error(`unknown or incomplete argument ${flag ?? ""}`);
    }
  }
  if (args.label === "") {
    throw new Error("--label is required");
  }
  return args;
}

/** Host names only, so nothing but a host can be carved out of the proxy. */
export function readDirectHosts(raw: string | undefined): string[] {
  if (raw === undefined) {
    return [...DEFAULT_DIRECT_HOSTS];
  }
  const hosts = raw
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host !== "");
  const invalid = hosts.find((host) => !/^[A-Za-z0-9.-]+$/.test(host));
  if (invalid !== undefined) {
    throw new Error(`${DIRECT_HOSTS_ENV} takes comma-separated host names; got "${invalid}"`);
  }
  return hosts;
}

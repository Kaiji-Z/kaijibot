/**
 * Runtime proof that the A/B gateways stay inside their copies: the listening
 * sockets of each gateway's process tree, the files that tree holds open under
 * the real state directory, and traces of the run id under the real state
 * directory. Linux only (`/proc`, `ss`); the harness is an operator tool for
 * the machine that hosts the gateway.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A process and every descendant of it. */
export function processTree(pid: number): number[] {
  const parents = new Map<number, number>();
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) {
      continue;
    }
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const parent = Number(fields[1]);
      parents.set(Number(entry), Number.isFinite(parent) ? parent : 0);
    } catch {
      // The process exited between readdir and read.
    }
  }
  const tree = [pid];
  for (let index = 0; index < tree.length; index += 1) {
    const parent = tree[index];
    if (parent === undefined) {
      continue;
    }
    for (const [child, childParent] of parents) {
      if (childParent === parent && !tree.includes(child)) {
        tree.push(child);
      }
    }
  }
  return tree;
}

/** TCP ports something in the process tree listens on. */
export function listeningPorts(pid: number): number[] {
  const result = spawnSync("ss", ["-ltnpH"], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`ss exited with ${String(result.status)}`);
  }
  const tree = new Set(processTree(pid));
  const ports = new Set<number>();
  for (const line of result.stdout.split("\n")) {
    const owners = [...line.matchAll(/pid=(\d+)/g)].map((match) => Number(match[1]));
    if (!owners.some((owner) => tree.has(owner))) {
      continue;
    }
    const local = line.split(/\s+/)[3];
    const port = local === undefined ? Number.NaN : Number(local.slice(local.lastIndexOf(":") + 1));
    if (Number.isFinite(port)) {
      ports.add(port);
    }
  }
  return [...ports].toSorted((a, b) => a - b);
}

/**
 * Top-level entries of `prefix` that the process tree holds open, with the
 * number of open descriptors for each. Only the first path component is
 * reported: names below it can carry user identifiers.
 */
export function openUnder(pid: number, prefix: string): Record<string, number> {
  const hits: Record<string, number> = {};
  for (const member of processTree(pid)) {
    let descriptors: string[] = [];
    try {
      descriptors = fs.readdirSync(`/proc/${String(member)}/fd`);
    } catch {
      continue;
    }
    for (const descriptor of descriptors) {
      let target = "";
      try {
        target = fs.readlinkSync(`/proc/${String(member)}/fd/${descriptor}`);
      } catch {
        continue;
      }
      if (target === prefix || target.startsWith(`${prefix}/`)) {
        const top = target === prefix ? "." : target.slice(prefix.length + 1).split("/")[0];
        const seen = top === undefined ? 0 : hits[top];
        if (top !== undefined) {
          hits[top] = seen + 1;
        }
      }
    }
  }
  return hits;
}

/** Paths under `root` whose name carries `marker` (count only). */
export function countNamedUnder(root: string, marker: string): number {
  const result = spawnSync("find", [root, "-name", `*${marker}*`], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`find exited with ${String(result.status)}`);
  }
  return result.stdout.split("\n").filter((line) => line !== "").length;
}

/** How many times `marker` occurs in a text file. */
export function countInFile(file: string, marker: string): number {
  const text = fs.readFileSync(file, "utf8");
  return text.split(marker).length - 1;
}

export type IsolationReport = {
  ports: Record<string, number[]>;
  openUnderRealState: Record<string, Record<string, number>>;
};

/**
 * Throws when a gateway listens on one of the production ports or holds a file
 * open under the real state directory.
 */
export function assertIsolated(params: {
  gateways: readonly { name: string; pid: number }[];
  realStateDir: string;
  forbiddenPorts: readonly number[];
}): IsolationReport {
  const ports: Record<string, number[]> = {};
  const openUnderRealState: Record<string, Record<string, number>> = {};
  for (const gateway of params.gateways) {
    ports[gateway.name] = listeningPorts(gateway.pid);
    openUnderRealState[gateway.name] = openUnder(gateway.pid, params.realStateDir);
  }
  const problems: string[] = [];
  for (const [name, list] of Object.entries(ports)) {
    const clash = list.filter((port) => params.forbiddenPorts.includes(port));
    if (clash.length > 0) {
      problems.push(`${name} listens on production port(s) ${clash.join(", ")}`);
    }
  }
  for (const [name, hits] of Object.entries(openUnderRealState)) {
    const opened = Object.entries(hits).map(([top, count]) => `${top} (${String(count)})`);
    if (opened.length > 0) {
      problems.push(
        `${name} holds files open under the real state directory: ${opened.join(", ")}`,
      );
    }
  }
  if (problems.length > 0) {
    throw new Error(`isolation violated:\n- ${problems.join("\n- ")}`);
  }
  return { ports, openUnderRealState };
}

export { isRecord };
